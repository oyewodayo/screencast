// Briefcast macOS Native System-Audio Capture Helper (ScreenCaptureKit, macOS 13.0+)
//
// Captures desktop ("what you hear") audio directly via Apple's ScreenCaptureKit without needing
// BlackHole, Loopback, or any virtual audio driver, streaming interleaved 48 kHz stereo Float32
// (`f32le`) PCM into a POSIX named FIFO that Briefcast's ffmpeg recording command reads.
//
// Protocol with parent Briefcast process:
//   1. Parent creates FIFO via `mkfifo` and spawns:
//        briefcast-sck-audio --fifo <path> [--sample-rate 48000] [--exclude-pid <pid>]
//   2. Once ScreenCaptureKit capture starts successfully, this helper prints `READY\n` to stdout
//      (flushed immediately) and opens the FIFO for writing on a background queue so the parent
//      can spawn ffmpeg without a POSIX FIFO open deadlock.
//   3. On SIGTERM / SIGINT / broken pipe (ffmpeg stopped), capture stops and the process exits 0.

import Foundation
import CoreMedia
import AVFoundation
import Darwin
import ScreenCaptureKit

private func logErr(_ msg: String) {
    if let data = (msg + "\n").data(using: .utf8) {
        FileHandle.standardError.write(data)
    }
}

private struct CliArgs {
    var fifoPath: String = ""
    var sampleRate: Int = 48_000
    var excludePid: pid_t = 0
}

private func parseArgs() -> CliArgs {
    var out = CliArgs()
    let args = CommandLine.arguments
    var i = 1
    while i < args.count {
        switch args[i] {
        case "--fifo":
            if i + 1 < args.count { out.fifoPath = args[i + 1]; i += 1 }
        case "--sample-rate":
            if i + 1 < args.count, let sr = Int(args[i + 1]) { out.sampleRate = sr; i += 1 }
        case "--exclude-pid":
            if i + 1 < args.count, let pid = Int32(args[i + 1]) { out.excludePid = pid; i += 1 }
        default:
            break
        }
        i += 1
    }
    return out
}

@available(macOS 13.0, *)
private final class AudioStreamHandler: NSObject, SCStreamOutput, SCStreamDelegate {
    private let fdLock = NSLock()
    private var fifoFd: Int32 = -1
    private var closed = false
    private var scratch = [Float32]()
    var onBrokenPipe: (() -> Void)?

    func attachFifoFd(_ fd: Int32) {
        fdLock.lock()
        if closed {
            Darwin.close(fd)
        } else {
            fifoFd = fd
        }
        fdLock.unlock()
    }

    func closeFifo() {
        fdLock.lock()
        closed = true
        if fifoFd >= 0 {
            Darwin.close(fifoFd)
            fifoFd = -1
        }
        fdLock.unlock()
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        logErr("SCStream stopped with error: \(error.localizedDescription)")
        onBrokenPipe?()
    }

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        guard type == .audio, CMSampleBufferIsValid(sampleBuffer) else { return }

        fdLock.lock()
        let fd = fifoFd
        fdLock.unlock()
        if fd < 0 { return }

        guard let fmtDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(fmtDesc) else {
            return
        }
        let asbd = asbdPtr.pointee
        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        guard isFloat, asbd.mBitsPerChannel == 32 else { return }
        let isNonInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0
        let channels = Int(asbd.mChannelsPerFrame)
        guard channels >= 1 else { return }

        var blockBuffer: CMBlockBuffer?
        var neededSize = 0
        let sizeStatus = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &neededSize,
            bufferListOut: nil,
            bufferListSize: 0,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: 0,
            blockBufferOut: &blockBuffer
        )
        guard sizeStatus == noErr || sizeStatus == kCMSampleBufferError_BufferHasNoSampleSizes,
              neededSize > 0 else {
            return
        }

        let rawList = UnsafeMutableRawPointer.allocate(
            byteCount: neededSize,
            alignment: MemoryLayout<AudioBufferList>.alignment
        )
        defer { rawList.deallocate() }
        let ablPtr = rawList.bindMemory(to: AudioBufferList.self, capacity: 1)

        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: ablPtr,
            bufferListSize: neededSize,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
            blockBufferOut: &blockBuffer
        )
        guard status == noErr else { return }

        let buffers = UnsafeMutableAudioBufferListPointer(ablPtr)
        guard let firstBuf = buffers.first, let firstData = firstBuf.mData else { return }

        if isNonInterleaved {
            let frames = Int(firstBuf.mDataByteSize) / MemoryLayout<Float32>.size
            if frames <= 0 { return }
            let left = firstData.bindMemory(to: Float32.self, capacity: frames)
            let right: UnsafeMutablePointer<Float32>
            if buffers.count >= 2, let rData = buffers[1].mData {
                right = rData.bindMemory(to: Float32.self, capacity: frames)
            } else {
                right = left
            }
            if scratch.count < frames * 2 {
                scratch = [Float32](repeating: 0, count: frames * 2)
            }
            for i in 0..<frames {
                scratch[i * 2] = left[i]
                scratch[i * 2 + 1] = right[i]
            }
            let byteCount = frames * 2 * MemoryLayout<Float32>.size
            let ok = scratch.withUnsafeBytes { raw -> Bool in
                guard let base = raw.baseAddress else { return true }
                return writeAll(fd: fd, ptr: base, count: byteCount)
            }
            if !ok { onBrokenPipe?() }
        } else if channels == 2 {
            let byteCount = Int(firstBuf.mDataByteSize)
            if byteCount > 0 && !writeAll(fd: fd, ptr: firstData, count: byteCount) {
                onBrokenPipe?()
            }
        } else {
            // Interleaved mono or >2ch -> downmix/duplicate to stereo Float32.
            let totalSamples = Int(firstBuf.mDataByteSize) / MemoryLayout<Float32>.size
            let frames = totalSamples / channels
            if frames <= 0 { return }
            let src = firstData.bindMemory(to: Float32.self, capacity: totalSamples)
            if scratch.count < frames * 2 {
                scratch = [Float32](repeating: 0, count: frames * 2)
            }
            for i in 0..<frames {
                let l = src[i * channels]
                let r = channels >= 2 ? src[i * channels + 1] : l
                scratch[i * 2] = l
                scratch[i * 2 + 1] = r
            }
            let byteCount = frames * 2 * MemoryLayout<Float32>.size
            let ok = scratch.withUnsafeBytes { raw -> Bool in
                guard let base = raw.baseAddress else { return true }
                return writeAll(fd: fd, ptr: base, count: byteCount)
            }
            if !ok { onBrokenPipe?() }
        }
    }

    private func writeAll(fd: Int32, ptr: UnsafeRawPointer, count: Int) -> Bool {
        var offset = 0
        while offset < count {
            let written = Darwin.write(fd, ptr.advanced(by: offset), count - offset)
            if written > 0 {
                offset += written
            } else if written < 0 && errno == EINTR {
                continue
            } else {
                return false
            }
        }
        return true
    }
}

@available(macOS 13.0, *)
private func runCapture(args: CliArgs) -> Int32 {
    let stopSem = DispatchSemaphore(value: 0)
    let audioQueue = DispatchQueue(label: "com.withbriefs.briefcast.sck-audio", qos: .userInteractive)
    let handler = AudioStreamHandler()
    var activeStream: SCStream?

    let triggerStop = {
        handler.closeFifo()
        stopSem.signal()
    }
    handler.onBrokenPipe = triggerStop

    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
    termSource.setEventHandler(handler: triggerStop)
    termSource.resume()
    let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
    intSource.setEventHandler(handler: triggerStop)
    intSource.resume()

    let startSem = DispatchSemaphore(value: 0)
    var startError: String?

    Task {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(
                false,
                onScreenWindowsOnly: false
            )
            guard let display = content.displays.first else {
                startError = "No displays found for ScreenCaptureKit audio capture."
                startSem.signal()
                return
            }
            var excludedApps: [SCRunningApplication] = []
            if args.excludePid > 0 {
                excludedApps = content.applications.filter { $0.processID == args.excludePid }
            }
            let filter = SCContentFilter(
                display: display,
                excludingApplications: excludedApps,
                exceptingWindows: []
            )
            let config = SCStreamConfiguration()
            config.capturesAudio = true
            config.excludesCurrentProcessAudio = true
            config.sampleRate = args.sampleRate
            config.channelCount = 2
            // Minimal video footprint since ffmpeg captures the screen directly.
            config.width = 2
            config.height = 2
            config.minimumFrameInterval = CMTime(value: 1, timescale: 1)

            let stream = SCStream(filter: filter, configuration: config, delegate: handler)
            try stream.addStreamOutput(handler, type: .audio, sampleHandlerQueue: audioQueue)
            try await stream.startCapture()
            activeStream = stream
            startSem.signal()
        } catch {
            startError = error.localizedDescription
            startSem.signal()
        }
    }

    startSem.wait()

    if let err = startError {
        logErr("ScreenCaptureKit audio start failed: \(err)")
        return 1
    }

    // Signal readiness BEFORE opening the FIFO for writing so the parent spawns ffmpeg immediately
    // and the open(O_WRONLY) unblocks as soon as ffmpeg opens the reader end.
    if let ready = "READY\n".data(using: .utf8) {
        FileHandle.standardOutput.write(ready)
    }
    fflush(stdout)

    let fifoPath = args.fifoPath
    DispatchQueue.global(qos: .userInitiated).async {
        let fd = Darwin.open(fifoPath, O_WRONLY)
        if fd >= 0 {
            handler.attachFifoFd(fd)
        } else {
            logErr("Failed to open audio FIFO \(fifoPath): errno=\(errno)")
            triggerStop()
        }
    }

    stopSem.wait()

    if let stream = activeStream {
        let done = DispatchSemaphore(value: 0)
        Task {
            try? await stream.stopCapture()
            done.signal()
        }
        _ = done.wait(timeout: .now() + 1.0)
    }
    withExtendedLifetime((termSource, intSource)) {}
    return 0
}

private let args = parseArgs()
if args.fifoPath.isEmpty {
    logErr("Usage: briefcast-sck-audio --fifo <path> [--sample-rate 48000] [--exclude-pid <pid>]")
    exit(2)
}

signal(SIGPIPE, SIG_IGN)

if #available(macOS 13.0, *) {
    exit(runCapture(args: args))
} else {
    logErr("ScreenCaptureKit system audio requires macOS 13.0 or newer.")
    exit(3)
}
