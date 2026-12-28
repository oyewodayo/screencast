# Audio roadmap

Briefcast's Fairlight Pro Audio engine now delivers **industry-standard broadcast & post-production mixing** with **sample-exact live AudioWorklet preview ↔ FFmpeg export parity**.

## Done (Completed through v0.2.3)

- **6-Band Interactive Parametric EQ + Live 60 fps FFT Spectrum (`ParametricEqGraph.tsx`, `track-fx-processor.js`, `audio_fx.rs`):** Drag up to 6 frequency bands (`HPF`, `Low Shelf`, `Bell`, `High Shelf`, `LPF`, `Notch`) directly over a live real-time FFT frequency spectrum (scroll wheel for `Q`, double-click to bypass), backed by double-precision (`r=f64`) RBJ biquads matched sample-for-sample to FFmpeg.
- **Studio Space Reverb (`Room`, `Studio`, `Plate`, `Hall`):** Zero-latency stereo algorithmic reverb in `track-fx-processor.js` matched to calibrated multi-tap FFmpeg `aecho` chains with `Mix`, `Decay`, and `Damping` controls.
- **Broadcast De-Esser & Mid-Side Stereo Imaging (`width` / `pan`):** Smooth dynamic high-band vocal sibilance reduction (`4–10 kHz` + `deesser` on export) and exact Mid-Side stereo width (`0% Mono` ↔ `100% Stereo` ↔ `200% Wide`) + balance panning.
- **Clip / Channel Gain Trim (`gainDb`, `-24..+24 dB`):** Independent pre-FX gain trim in dB right inside the Fairlight `Channel` tab without shifting volume automation curves or track faders.
- **1-Click Studio Voice Presets (`VOICE_CHAIN_PRESETS`):** *Broadcast Podcast*, *Cinema Voiceover*, *Clear Dialogue*, and *Radio / Host* — combining 6-band Parametric EQ, De-Esser, and Vocal Compression in one click.
- **4-Tab Fairlight Pro Audio Console (`FairlightAudioPanel.tsx`):** `Channel` (Voice Presets, Clip Gain, AI Noise Reduction / Voice Isolate, 80Hz Rumble Cut, 50/60Hz Hum Notch, Silence Gate, Loudness Leveler, Pitch Shift), `EQ` (6-Band Parametric EQ + Live Spectrum), `Dyn & FX` (Compressor + **Live Gain-Reduction Meter**, De-Esser, Studio Reverb, Stereo Width & Pan), and `Master` (Live **EBU R128 Momentary / Short-Term / Integrated LUFS & True-Peak dBTP** meters, Master Trim, True-Peak Brickwall Limiter with `-14 / -16 / -23 LUFS` targets, Music/Voiceover Bus, and VST3/CLAP/AU plugin scanner).
- **Volume automation:** a volume line drawn on the waveform, sounding the same in preview and export.
- **Master bus:** a true-peak limiter, EBU R128 loudness meters and loudness targets on export.
- **Playback bleed removal:** native, for takes of any length.
- **Long-file support:** streamed peaks, ranges and writers; segmented processing; a 100-hour audio-only canvas; a viewport-driven filmstrip.
- **Automatic joins (`audioJoins.ts`):** equal-power crossfades on overlaps, 8 ms click-proof fades on mid-sound cuts, and seamless splits across preview, mixer, Save as, and export.
- **Ducking you can see:** shaded dip on the music track (`DuckShade.tsx`) and live ducking meter on its mixer strip.
- **"Make it sound pro" (`soundPro.ts`, `SoundProPopover.tsx`):** one click cleans and levels voice, ducks music, engages limiter, and sets loudness for YouTube, podcast, or broadcast (one undo step + Before/After switch).

## Future Post-v0.2.3 Ideas

- **Live In-Process VST3 / CLAP / AU Hosting:** Load discovered third-party plugins directly inside channel inserts (scanner is already live in `Studio → Audio → Master`).
- **Multi-Take Batch Loudness Match:** One-click R128 perceived-loudness alignment across every individual clip on `V1` and dialogue tracks.
- **5.1 / Dolby Atmos Spatial Surround Bus:** Multi-channel bed panning and stems delivery.
