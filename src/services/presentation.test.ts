import { describe, expect, it } from "vitest";
import { PHONE_CAMERA_DEVICE, PHONE_CAMERA_LABEL } from "./phoneCamera";
import {
    SCREEN_SHARE_SOURCE,
    cameraDisplayName,
    getPresentationState,
    liveCamera,
    presentationActionForKey,
    visibleCameras,
    type PresentationState,
} from "./presentation";
import { formatTranscriptPlainText, formatTranscriptSrt, type TranscriptEntry } from "./presentationTranscript";

function makeState(overrides: Partial<PresentationState> = {}): PresentationState {
    return {
        ...getPresentationState(),
        cameras: ["Integrated Webcam", PHONE_CAMERA_DEVICE],
        hidden: [],
        phoneConnected: false,
        screenActive: false,
        screenLabel: "Screen Share",
        layout: "grid",
        live: null,
        ...overrides,
    };
}

describe("Live Studio presentation helpers", () => {
    it("auto-hides disconnected Phone Camera whenever another source exists", () => {
        const offline = makeState({
            cameras: ["Integrated Webcam", PHONE_CAMERA_DEVICE],
            phoneConnected: false,
        });
        expect(visibleCameras(offline)).toEqual(["Integrated Webcam"]);
        expect(liveCamera(offline)).toBe("Integrated Webcam");

        const online = makeState({
            cameras: ["Integrated Webcam", PHONE_CAMERA_DEVICE],
            phoneConnected: true,
        });
        expect(visibleCameras(online)).toEqual(["Integrated Webcam", PHONE_CAMERA_DEVICE]);
    });

    it("falls back to Phone Camera if it is the only source available", () => {
        const onlyPhone = makeState({
            cameras: [PHONE_CAMERA_DEVICE],
            phoneConnected: false,
        });
        expect(visibleCameras(onlyPhone)).toEqual([PHONE_CAMERA_DEVICE]);
    });

    it("resolves custom labels, screen labels, and phone camera display names", () => {
        expect(cameraDisplayName(PHONE_CAMERA_DEVICE)).toBe(PHONE_CAMERA_LABEL);
        expect(cameraDisplayName(SCREEN_SHARE_SOURCE, undefined, "Keynote Slides")).toBe("Keynote Slides");
        expect(cameraDisplayName("Integrated Webcam", { "Integrated Webcam": "Main Cam" })).toBe("Main Cam");
    });

    it("maps studio hotkeys for all 5 layouts and overlays", () => {
        const keyEvt = (key: string, code = "", shiftKey = false) =>
            ({ key, code, shiftKey, ctrlKey: false, altKey: false, metaKey: false, target: null }) as unknown as KeyboardEvent;

        expect(presentationActionForKey(keyEvt("g"))).toEqual({ type: "layout", layout: "grid" });
        expect(presentationActionForKey(keyEvt("s"))).toEqual({ type: "layout", layout: "spotlight" });
        expect(presentationActionForKey(keyEvt("p"))).toEqual({ type: "layout", layout: "pip" });
        expect(presentationActionForKey(keyEvt("b"))).toEqual({ type: "layout", layout: "side-by-side" });
        expect(presentationActionForKey(keyEvt("o"))).toEqual({ type: "layout", layout: "single" });
        expect(presentationActionForKey(keyEvt("t"))).toEqual({ type: "toggle-lower-third" });
        expect(presentationActionForKey(keyEvt("c"))).toEqual({ type: "toggle-captions" });
        expect(presentationActionForKey(keyEvt("q"))).toEqual({ type: "clear-quote" });
        expect(presentationActionForKey(keyEvt("2", "Digit2"))).toEqual({ type: "cut", index: 2 });
        expect(presentationActionForKey(keyEvt("2", "Digit2", true))).toEqual({ type: "toggle", index: 2 });
    });

    it("formats timestamped SRT and plain-text live transcripts", () => {
        const entries: TranscriptEntry[] = [
            { id: "1", text: "Welcome to Briefcast Live Studio.", startSec: 1.5, endSec: 4.2, timeLabel: "00:01", createdAt: 1000 },
            { id: "2", text: "Let's walk through the demo.", startSec: 5.0, endSec: 7.4, timeLabel: "00:05", createdAt: 5000 },
        ];
        const srt = formatTranscriptSrt(entries);
        expect(srt).toContain("00:00:01,500 --> 00:00:04,200");
        expect(srt).toContain("Welcome to Briefcast Live Studio.");
        expect(srt).toContain("2\n00:00:05,000 --> 00:00:07,400");

        const plain = formatTranscriptPlainText(entries);
        expect(plain).toBe("[00:01] Welcome to Briefcast Live Studio.\n[00:05] Let's walk through the demo.");
    });
});
