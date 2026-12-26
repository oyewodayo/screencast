// src/editor/ai/localSmartPlanner.ts
//
// Zero-API-key, 100% offline natural-language planner for Briefcast's AI Director.
// Parses single or compound creator editing instructions against EditorProjectSnapshot
// into validated, previewable, undoable EditorCommand plans.

import type { EditorCommand } from "../editorCommands";
import type { EditorProjectSnapshot } from "../editorTypes";
import type { CaptionPosition, CaptionStylePreset, ColorFilterPreset, GradeLookName, KenBurnsPreset, TransitionType } from "../../utils/videoEditTypes";
import type { AiDirectorPlan, AiPlanStep } from "./aiDirectorTypes";

let planSeq = 0;

function parseTimeToken(token: string): number | null {
  const trimmed = token.trim().toLowerCase();
  const mmss = trimmed.match(/^(\d+):(\d+(?:\.\d+)?)$/);
  if (mmss) return parseInt(mmss[1], 10) * 60 + parseFloat(mmss[2]);
  const sec = trimmed.match(/^(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)?$/);
  if (sec) return parseFloat(sec[1]);
  return null;
}

function resolveTargetClipIds(clause: string, snapshot: EditorProjectSnapshot): string[] {
  const lower = clause.toLowerCase();
  if (/\ball\s+clips?\b|\bevery\s+clip\b|\bwhole\s+video\b|\bentire\s+video\b/.test(lower)) {
    return snapshot.clips.map((c) => c.id);
  }
  const numMatch = lower.match(/\bclip\s*#?\s*(\d+)\b/);
  if (numMatch) {
    const idx = parseInt(numMatch[1], 10) - 1;
    if (idx >= 0 && idx < snapshot.clips.length) return [snapshot.clips[idx].id];
  }
  if (/\bfirst\s+clip\b/.test(lower) && snapshot.clips[0]) return [snapshot.clips[0].id];
  if (/\blast\s+clip\b/.test(lower) && snapshot.clips.length > 0) {
    return [snapshot.clips[snapshot.clips.length - 1].id];
  }
  if (snapshot.selection?.kind === "clip" && snapshot.selection.ids.length > 0) {
    return snapshot.selection.ids;
  }
  return snapshot.clips.map((c) => c.id);
}

const TRANSITION_ALIASES: Array<[RegExp, TransitionType, string]> = [
  [/\bcrossfade\b|\bfade\s*in\b|\bdissolve\b/, "fade", "Crossfade"],
  [/\bfade\s*(?:to\s*)?black\b|\bdip\s*to\s*black\b/, "fadeblack", "Fade to black"],
  [/\bflash\b|\bfade\s*white\b/, "fadewhite", "Flash"],
  [/\blight\s*leak\b/, "lightleak", "Light leak"],
  [/\bwhip\b/, "whip", "Whip pan"],
  [/\bzoom\s*blur\b/, "zoomblur", "Zoom blur"],
  [/\bglitch\b/, "glitch", "Glitch"],
  [/\bcube\b/, "cube", "3D Cube"],
  [/\bflip\b/, "flip", "Flip"],
  [/\bpush\b/, "push", "Push"],
  [/\bslide\s*left\b/, "slideleft", "Slide left"],
  [/\bslide\s*right\b/, "slideright", "Slide right"],
  [/\bwipe\s*left\b/, "wipeleft", "Wipe left"],
  [/\bwipe\s*right\b/, "wiperight", "Wipe right"],
  [/\bspin\b/, "spin", "Spin"],
  [/\biris\b/, "iris", "Iris"],
];

const LOOK_ALIASES: Array<[RegExp, GradeLookName, string]> = [
  [/\bteal\s*(?:&|and)?\s*orange\b|\bblockbuster\b/, "tealorange", "Teal & Orange"],
  [/\bgolden\s*hour\b|\bgolden\b/, "golden", "Golden Hour"],
  [/\bneon\s*night\b|\bcyber\b/, "cyber", "Neon Night"],
  [/\bfilm\b|\bcinematic\s*film\b/, "film", "Film"],
  [/\bmoody\b/, "moody", "Moody"],
  [/\bbleach\b/, "bleach", "Bleach"],
  [/\bpastel\b/, "pastel", "Pastel"],
  [/\bnoir\b|\bblack\s*(?:&|and)\s*white\b|\bb&w\b/, "noir", "Noir"],
];

const COLOR_PRESET_ALIASES: Array<[RegExp, ColorFilterPreset, string]> = [
  [/\bvibrant\b/, "vibrant", "Vibrant"],
  [/\bcinematic\b/, "cinematic", "Cinematic"],
  [/\bwarm\b/, "warm", "Warm"],
  [/\bcool\b/, "cool", "Cool"],
  [/\bvignette\b/, "vignette", "Vignette"],
];

const MOTION_ALIASES: Array<[RegExp, KenBurnsPreset, string]> = [
  [/\bpunch[\s-]*in\b/, "punch-in", "Punch in"],
  [/\bzoom[\s-]*in\b/, "zoom-in", "Zoom in"],
  [/\bzoom[\s-]*out\b/, "zoom-out", "Zoom out"],
  [/\bsmooth\s*push\b|\bdolly\b/, "push", "Smooth push"],
  [/\bbounce[\s-]*in\b/, "bounce-in", "Bounce in"],
  [/\bshake\b/, "shake", "Camera shake"],
  [/\bvibrate\b/, "vibrate", "Vibrate"],
  [/\bsway\b/, "sway", "Sway"],
  [/\bdrift\b/, "drift", "Drift"],
  [/\bfloat\b/, "float", "Float"],
  [/\bbreathe\b/, "breathe", "Breathe"],
  [/\bpulse\b/, "pulse", "Pulse"],
  [/\bpan\s*left\b/, "pan-left", "Pan left"],
  [/\bpan\s*right\b/, "pan-right", "Pan right"],
];

function splitClauses(prompt: string): string[] {
  // Preserve quoted text while splitting compound sentences on `;`, ` then `, or `, and ` / ` and `.
  const tokens: string[] = [];
  let current = "";
  let inQuote: '"' | "'" | null = null;
  for (let i = 0; i < prompt.length; i++) {
    const ch = prompt[i];
    if ((ch === '"' || ch === "'") && (!inQuote || inQuote === ch)) {
      inQuote = inQuote ? null : ch;
      current += ch;
      continue;
    }
    if (!inQuote && (ch === ";" || ch === "\n")) {
      if (current.trim()) tokens.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) tokens.push(current.trim());

  const result: string[] = [];
  for (const chunk of tokens) {
    // Split on ", and " / " then " / " and " only outside quotes (never split "find and hide")
    const parts = chunk.split(/(?=(?:[^"']*["'][^"']*["'])*[^"']*$)(?:,\s*and\s+|\s+then\s+|,\s+(?=(?:add|cut|remove|apply|speed|slow|mute|unmute|flip|split|delete|duplicate|save|export|open|seek|jump|make|blur|hide|redact|censor|mask|cover)\b)|(?<!\bfind)\s+and\s+(?=(?:add|cut|remove|apply|speed|slow|mute|unmute|flip|split|delete|duplicate|save|export|open|seek|jump|make|blur|hide|redact|censor|mask|cover)\b))/i);
    for (const p of parts) {
      if (p.trim()) result.push(p.trim());
    }
  }
  return result;
}

export function planLocally(prompt: string, snapshot: EditorProjectSnapshot): AiDirectorPlan {
  const clauses = splitClauses(prompt);
  const steps: AiPlanStep[] = [];
  const warnings: string[] = [];

  const pushStep = (description: string, command: EditorCommand) => {
    steps.push({
      id: `step_${++planSeq}`,
      description,
      command,
      enabled: true,
    });
  };

  for (const clause of clauses) {
    const lower = clause.toLowerCase();

    // 1. Save Snapshot
    const snapMatch = clause.match(/\b(?:save|create|make)\s+(?:a\s+)?(?:snapshot|checkpoint|backup)(?:\s+(?:named|called)?\s*["']?([^"']+)["']?)?/i);
    if (snapMatch) {
      const name = (snapMatch[1] ?? "AI checkpoint").trim();
      pushStep(`Save snapshot "${name}"`, { type: "project.saveSnapshot", name });
      continue;
    }

    // 1.5 Local Find & Hide / Auto-Redact Sensitive Data (100% offline local OS OCR)
    if (
      /\b(?:clear|remove|delete|wipe|erase)\s+(?:all\s+)?(?:the\s+)?(?:blurs?|blur\s+(?:regions?|overlays?|boxes?|tracks?))\b/i.test(
        lower
      )
    ) {
      pushStep("Remove all blur regions on the timeline (Ctrl+Z to undo)", {
        type: "overlay.clearBlurs",
      });
      continue;
    }

    if (
      /\b(?:blur|hide|censor)\s+(?:everyone|every\s+other\s+(?:person|face)|all\s+other\s+(?:people|faces)|others?)\b/i.test(
        lower
      ) ||
      /\bkeep\s+(?:only\s+)?me\s+(?:unblurred|clear)\b/i.test(lower)
    ) {
      pushStep('Open Find & hide — select "Everyone else" and circle your face to stay clear', {
        type: "mode.set",
        mode: "find-hide",
      });
      continue;
    }

    if (
      /\b(?:text|title|words?)\s+behind\s+(?:the\s+)?(?:subject|person|me|speaker)\b/i.test(lower) ||
      /\bput\s+["'][^"']+["']\s+behind\s+(?:the\s+)?(?:subject|person|me|speaker)\b/i.test(lower)
    ) {
      const quoted = clause.match(/["“']([^"”']+)["”']/);
      const titleText = quoted?.[1]?.trim() || "MAIN CHARACTER";
      const color = /\bgold|yellow\b/.test(lower)
        ? "#fde047"
        : /\bcyan|blue\b/.test(lower)
          ? "#38bdf8"
          : /\bred\b/.test(lower)
            ? "#f87171"
            : "#ffffff";
      pushStep(`Place "${titleText.toUpperCase()}" behind moving subject (local GPU MagicMask)`, {
        type: "fx.textBehindSubject",
        text: titleText,
        color,
      });
      continue;
    }

    if (
      /\b(?:magic\s*mask|isolate\s+(?:the\s+)?(?:subject|person|me|speaker)|blur\s+(?:the\s+)?background|separate\s+(?:the\s+)?subject)\b/i.test(
        lower
      )
    ) {
      pushStep("Run moving-video MagicMask (GPU subject matting + blurred background)", {
        type: "fx.magicMask",
        blurBackground: !/\bno\s+blur\b/.test(lower),
      });
      continue;
    }

    if (/\b(?:open|show|launch|start)\s+(?:find\s*(?:&|and)\s*hide|redact)\b/i.test(lower)) {
      pushStep("Open Find & hide tool", { type: "mode.set", mode: "find-hide" });
      continue;
    }

    // 1.55 AI Subject Cutout & Flash FX (100% offline local RVM cutout + canvas silhouette/outline)
    if (
      /\b(?:white\s+silhouette|silhouette\s+flash|cutout\s+flash|double\s+strobe|strobe\s+flash|neon\s+aura|ghost\s+echo|clone\s+(?:split|burst)|sticker\s+(?:cutout|pop)|spotlight\s+(?:outline|speaker|subject)|rgb\s+(?:chromatic|split)|chromatic\s+split|(?:radiant|golden|holy)\s+halo|halo\s+glow|outline\s+(?:the\s+)?(?:speaker|person|subject|preacher|man)|flash\s+(?:around|on)\s+(?:the\s+)?(?:speaker|person|subject|man)|capcut\s+(?:flash|cutout|edit))\b/i.test(
        lower
      )
    ) {
      const presetId = /\bdouble\s+strobe|strobe\b/.test(lower)
        ? "double-strobe-flash"
        : /\bneon\s+aura|neon\b/.test(lower)
          ? "neon-aura-cutout"
          : /\bghost|clone\b/.test(lower)
            ? "ghost-echo-split"
            : /\bsticker|comic\b/.test(lower)
              ? "comic-sticker-pop"
              : /\bspotlight\b/.test(lower)
                ? "spotlight-outline"
                : /\bchromatic|rgb\b/.test(lower)
                  ? "chromatic-split"
                  : /\bhalo|holy\b/.test(lower)
                    ? "holy-halo-glow"
                    : "white-silhouette-flash";
      const explicitPlayhead = /\b(?:at\s+playhead|here|freeze|spotlight|halo|chromatic|rgb)\b/.test(lower) && !/\bon\s+(?:the\s+)?cut\b/.test(lower);
      const mode: "cut" | "playhead" = explicitPlayhead || snapshot.clips.length < 2 ? "playhead" : "cut";
      const color = /\bgold|golden|yellow\b/.test(lower)
        ? "#fde047"
        : /\bcyan|blue|electric\b/.test(lower)
          ? "#38bdf8"
          : /\bpink|magenta\b/.test(lower)
            ? "#f472b6"
            : /\bgreen|emerald\b/.test(lower)
              ? "#34d399"
              : /\bpurple|violet\b/.test(lower)
                ? "#a78bfa"
                : undefined;
      const cutNumMatch = lower.match(/\bcut\s*#?\s*(\d+)\b/);
      let clipId: string | undefined;
      if (cutNumMatch) {
        const cutIdx = parseInt(cutNumMatch[1], 10);
        if (cutIdx >= 1 && cutIdx < snapshot.clips.length) {
          clipId = snapshot.clips[cutIdx].id;
        }
      }
      pushStep(
        `Apply AI Subject Cutout FX (${presetId.replace(/-/g, " ")}) ${mode === "cut" ? "on cut" : "at playhead"}`,
        {
          type: "fx.subjectCutout",
          presetId,
          mode,
          ...(color ? { color } : {}),
          ...(clipId ? { clipId } : {}),
          includeFlashTransition: mode === "cut",
          includeCutSound: mode === "cut",
        }
      );
      continue;
    }

    // 1.56 Viral / CapCut-style multi-step shortcut ("make this viral", "hype this video")
    if (/\b(?:make\s+(?:this|it)\s+viral|viral\s+(?:edit|cut|reel|short)|hype\s+(?:edit|video))\b/i.test(lower)) {
      pushStep("Energize flat stretches with dynamic camera motion & smooth cuts", {
        type: "magic.energizePacing",
      });
      pushStep(
        snapshot.clips.length >= 2
          ? "Add White Silhouette Cutout Flash transition + camera flash SFX"
          : "Add Radiant Halo Glow cutout accent at playhead",
        {
          type: "fx.subjectCutout",
          presetId: snapshot.clips.length >= 2 ? "white-silhouette-flash" : "holy-halo-glow",
          mode: snapshot.clips.length >= 2 ? "cut" : "playhead",
          includeFlashTransition: snapshot.clips.length >= 2,
          includeCutSound: snapshot.clips.length >= 2,
        }
      );
      if (snapshot.clips.length > 0) {
        pushStep(`Apply Film look to all ${snapshot.clips.length} clip(s)`, {
          type: "clip.updateEffects",
          clipIds: snapshot.clips.map((c) => c.id),
          patch: { grade: { look: { name: "film", intensity: 0.65 } } },
        });
      }
      continue;
    }

    // 1.6 Creator Magic Suite (100% offline local creative tools)
    if (
      /\b(?:energize|boost|fix|improve)\s+(?:the\s+)?(?:pacing|retention|boring\s+(?:parts?|sections?|clips?)|flat\s+(?:parts?|sections?))\b/i.test(
        lower
      )
    ) {
      pushStep("Energize flat timeline pacing with subtle motion & crossfades", {
        type: "magic.energizePacing",
      });
      continue;
    }

    if (
      /\b(?:add|insert|create|make|build)\s+(?:a\s+)?(?:cold\s*open|teaser\s*(?:hook|intro)?|hook\s+(?:at\s+(?:the\s+)?start|intro))\b/i.test(
        lower
      )
    ) {
      pushStep("Insert 3.8s Cold Open hook at 0:00 with whip transition", {
        type: "magic.insertColdOpen",
      });
      continue;
    }

    if (
      /\b(?:magic\s+callouts?|kinetic\s+stats?|illustrate\s+(?:the\s+)?(?:transcript|captions?)|callouts?\s+from\s+(?:transcript|captions?))\b/i.test(
        lower
      )
    ) {
      pushStep("Generate Brand Kit kinetic callouts from Whisper transcript", {
        type: "magic.addTranscriptCallouts",
      });
      continue;
    }

    if (
      /\b(?:auto[\s-]*detect|detect|generate|scan|create)\s+(?:screen\s+)?(?:steps?|youtube\s+chapters?|chapters?\s+from\s+screen)\b/i.test(
        lower
      )
    ) {
      const addLowerThirds = /\b(?:lower[\s-]*thirds?|overlays?|badges?|titles?)\b/i.test(lower);
      pushStep(
        addLowerThirds
          ? "Scan screen via OCR for YouTube chapters & Step lower-thirds"
          : "Scan screen via OCR and generate YouTube chapters",
        {
          type: "magic.detectScreenSteps",
          applyChapters: true,
          addLowerThirds,
        }
      );
      continue;
    }

    if (
      /\b(?:create|generate|make|build)\s+(?:a\s+)?(?:youtube\s+)?(?:magic\s+)?thumbnail\b/i.test(
        lower
      )
    ) {
      const titleMatch = clause.match(/["']([^"']{2,48})["']/);
      const headline = titleMatch ? titleMatch[1].trim() : undefined;
      pushStep(
        headline
          ? `Generate Text-Behind-Person thumbnail "${headline}" in Design Studio`
          : "Generate Text-Behind-Person thumbnail in Design Studio",
        {
          type: "magic.generateThumbnail",
          headline,
        }
      );
      continue;
    }

    if (
      /\b(?:launch\s+promo|product\s+promo|promo\s+pack|shopify\s+shell|promo\s+scenes?)\b/i.test(lower)
    ) {
      pushStep("Build full 4-scene SaaS Launch Promo from Project Bin & Brand Kit", {
        type: "magic.addPromoScene",
        templateId: "full-launch-pack",
      });
      continue;
    }

    if (/\b(?:color[\s-]*flip|feature\s+carousel)\b/i.test(lower)) {
      pushStep("Add 6-beat Color-Flip Feature Showcase scene", {
        type: "magic.addPromoScene",
        templateId: "promo-color-flip",
      });
      continue;
    }

    if (/\b(?:chat\s+prompt|ai\s+chat\s+scene)\b/i.test(lower)) {
      pushStep("Add 4-beat AI Chat Prompt Reveal scene", {
        type: "magic.addPromoScene",
        templateId: "promo-chat-prompt",
      });
      continue;
    }

    if (/\b(?:6[\s-]*card|ui\s+grid\s+zoom|grid\s+zoom[\s-]*out)\b/i.test(lower)) {
      pushStep("Add 6-Card UI Grid Zoom-Out scene from Project Bin", {
        type: "magic.addPromoScene",
        templateId: "promo-ui-grid-zoom",
      });
      continue;
    }

    // Cinetic Motion Engine (100% local offline planning): GPU motion blur, beat transitions,
    // light spill, rack focus, pace tightening, music beat sync, audio-reactive pulse, & active type presets.
    if (
      /\b(?:motion\s*blur|shutter\s*blur|seam\s*(?:split|transition)|halftone|motion\s*bands|pixel[\s-]*cut|coarse[\s-]*cut|advancing\s*matte|light\s*spill|rack\s*focus|tighten\s*(?:pace|slow|holds?)|snap\s*(?:scene\s*)?beats?\s*to\s*music|audio[\s-]*reactive|inline\s*sentence|split[\s-]*color\s*(?:type|headline|text)|passing[\s-]*(?:images?|cards?)\s*burst)\b/i.test(
        lower
      )
    ) {
      const cmd: Extract<EditorCommand, { type: "magic.applyCineticFx" }> = {
        type: "magic.applyCineticFx",
      };
      const labels: string[] = [];

      if (/\b(?:motion\s*blur|shutter\s*blur)\b/i.test(lower)) {
        const pct = lower.match(/(\d+)\s*%/);
        const val = /\b(?:off|remove|disable|no)\b/i.test(lower)
          ? 0
          : pct
            ? Math.max(0, Math.min(1, parseInt(pct[1], 10) / 100))
            : 0.5;
        cmd.motionBlur = val;
        labels.push(val === 0 ? "Disable GPU motion blur" : `Set GPU motion blur to ${Math.round(val * 100)}%`);
      }

      const beatNum = lower.match(/\bbeat\s*#?\s*(\d+)\b/);
      if (beatNum) {
        cmd.beatIndex = Math.max(0, parseInt(beatNum[1], 10) - 1);
      }

      if (/\bhalftone\b/i.test(lower)) {
        cmd.beatTransition = "halftone";
        labels.push("Apply Halftone GPU beat transition");
      } else if (/\bseam\b/i.test(lower)) {
        cmd.beatTransition = "seam";
        labels.push("Apply Open Seam GPU beat transition");
      } else if (/\bmotion\s*bands\b/i.test(lower)) {
        cmd.beatTransition = "bands";
        labels.push("Apply Motion Bands GPU beat transition");
      } else if (/\b(?:pixel[\s-]*cut|coarse[\s-]*cut)\b/i.test(lower)) {
        cmd.beatTransition = "coarseCut";
        labels.push("Apply Pixel-Grid Cut GPU beat transition");
      } else if (/\badvancing\s*matte\b/i.test(lower)) {
        cmd.beatTransition = "advancingMatte";
        labels.push("Apply Advancing Matte GPU beat transition");
      }

      if (/\blight\s*spill\b/i.test(lower)) {
        cmd.lightSpill = !/\b(?:off|remove|disable|no)\b/i.test(lower);
        labels.push(cmd.lightSpill ? "Enable Light Spill on Contact" : "Disable Light Spill");
      }
      if (/\brack\s*focus\b/i.test(lower)) {
        cmd.rackFocus = !/\b(?:off|remove|disable|no|clear)\b/i.test(lower);
        labels.push(cmd.rackFocus ? "Enable Shallow DoF Rack Focus" : "Clear Rack Focus");
      }
      if (/\btighten\s*(?:pace|slow|holds?)\b/i.test(lower)) {
        cmd.tightenPace = true;
        labels.push("Tighten slow Motion Scene holds");
      }
      if (/\bsnap\s*(?:scene\s*)?beats?\s*to\s*music\b/i.test(lower)) {
        cmd.snapToMusic = true;
        labels.push("Snap scene beats to music downbeats");
      }
      if (/\baudio[\s-]*reactive\b/i.test(lower)) {
        cmd.audioPulse = true;
        labels.push("Toggle Audio-Reactive Beat Pulse");
      }
      if (/\binline\s*sentence\b/i.test(lower)) {
        cmd.addPreset = "inline-sentence";
        labels.push("Add Cinetic Inline Sentence Reflow");
      } else if (/\bsplit[\s-]*color\s*(?:type|headline|text)\b/i.test(lower)) {
        cmd.addPreset = "split-type";
        labels.push("Add Split-Color Wipe Headline");
      } else if (/\bpassing[\s-]*(?:images?|cards?)\s*burst\b/i.test(lower)) {
        cmd.addPreset = "passing-burst";
        labels.push("Add Passing-Images Kinetic Burst");
      }

      if (labels.length > 0) {
        pushStep(labels.join(" · "), cmd);
        continue;
      }
    }

    if (
      /\b(?:auto[\s-]*cut\s+(?:to\s+)?(?:the\s+)?beats?|cut\s+(?:clips?\s+)?(?:to|on)\s+(?:the\s+)?beats?|beat\s+montage|sync\s+clips?\s+to\s+(?:the\s+)?beats?)\b/i.test(
        lower
      )
    ) {
      const everyBeats: 1 | 2 | 4 = /\b4\s*beats?\b/.test(lower)
        ? 4
        : /\b1\s*beat\b|\bevery\s+beat\b/.test(lower)
          ? 1
          : 2;
      const transitionStyle: "whip" | "flash" | "fade" | "none" = /\bflash\b/.test(lower)
        ? "flash"
        : /\bfade\b/.test(lower)
          ? "fade"
          : /\bno\s+transitions?\b/.test(lower)
            ? "none"
            : "whip";
      const fromBin = /\b(?:from\s+(?:the\s+)?(?:project\s+)?bin|project\s+bin)\b/i.test(lower);
      pushStep(
        `Auto-cut clips every ${everyBeats} beat${everyBeats === 1 ? "" : "s"} with ${transitionStyle} transitions`,
        {
          type: "magic.autoBeatCut",
          everyBeats,
          addMotion: true,
          transitionStyle,
          trimVideos: true,
          fromBin,
        }
      );
      continue;
    }

    const redactVerb = /\b(?:blur|hide|redact|censor|mask|cover|obfuscate)\b/i.test(lower);
    if (redactVerb) {
      const mentionsEmails = /\b(?:e-?mails?|mail\s+address(?:es)?)\b/i.test(lower);
      const mentionsPhones = /\b(?:phones?|phone\s+numbers?|mobile\s+numbers?|contact\s+numbers?|tel(?:ephone)?s?)\b/i.test(lower);
      const mentionsSecrets = /\b(?:api\s*keys?|secrets?|tokens?|jwts?|passwords?|credentials?)\b/i.test(lower);
      const mentionsCards = /\b(?:credit\s*cards?|cards?|ip\s*address(?:es)?|ips?)\b/i.test(lower);
      const mentionsSensitiveAll = /\b(?:sensitive(?:\s+data|\s+info(?:rmation)?)?|pii|personal\s+(?:data|info(?:rmation)?)|private\s+(?:data|info(?:rmation)?))\b/i.test(lower);

      const quotedTerms: string[] = [];
      const quoteRe = /["']([^"']{2,80})["']/g;
      let qm: RegExpExecArray | null;
      while ((qm = quoteRe.exec(clause)) !== null) {
        const term = qm[1].trim();
        if (term.length >= 2) quotedTerms.push(term);
      }

      if (
        mentionsEmails ||
        mentionsPhones ||
        mentionsSecrets ||
        mentionsCards ||
        mentionsSensitiveAll ||
        quotedTerms.length > 0
      ) {
        const detectEmails = mentionsEmails || mentionsSensitiveAll;
        const detectPhones = mentionsPhones || mentionsSensitiveAll;
        const detectSecrets = mentionsSecrets || mentionsSensitiveAll;
        const detectCards = mentionsCards;

        const clipNumMatch = lower.match(/\bclip\s*#?\s*(\d+)\b/);
        const wantsCurrentClip = /\b(?:this\s+clip|current\s+clip|selected\s+clips?)\b/i.test(lower);
        const wantsAllVideo = /\b(?:whole\s+video|entire\s+video|all\s+clips?|everywhere)\b/i.test(lower);

        let scope: "all" | "current" = "all";
        let clipIds: string[] | undefined;
        let scopeLabel = "whole video";

        if (clipNumMatch) {
          const idx = parseInt(clipNumMatch[1], 10) - 1;
          if (idx >= 0 && idx < snapshot.clips.length) {
            scope = "current";
            clipIds = [snapshot.clips[idx].id];
            scopeLabel = `Clip ${idx + 1}`;
          }
        } else if (wantsCurrentClip && !wantsAllVideo) {
          scope = "current";
          if (snapshot.selection?.kind === "clip" && snapshot.selection.ids.length > 0) {
            clipIds = [...snapshot.selection.ids];
            if (clipIds.length === 1) {
              const idx = snapshot.clips.findIndex((c) => c.id === clipIds![0]);
              scopeLabel = idx >= 0 ? `Clip ${idx + 1}` : "selected clip";
            } else {
              scopeLabel = `${clipIds.length} selected clips`;
            }
          } else {
            scopeLabel = "this clip";
          }
        }

        const effect: "blur" | "cover" = /\b(?:cover|black\s*out|solid\s+box)\b/i.test(lower)
          ? "cover"
          : "blur";
        const shape: "rectangle" | "ellipse" = /\b(?:oval|ellipse|circle)\b/i.test(lower)
          ? "ellipse"
          : "rectangle";

        const targets: string[] = [];
        if (detectEmails) targets.push("emails");
        if (detectPhones) targets.push("phone numbers");
        if (detectSecrets) targets.push("API keys/secrets");
        if (detectCards) targets.push("cards & IPs");
        if (quotedTerms.length > 0) targets.push(quotedTerms.map((t) => `"${t}"`).join(", "));

        pushStep(
          `${effect === "cover" ? "Cover" : "Blur"} ${targets.join(", ")} (${scopeLabel}) locally`,
          {
            type: "overlay.redactSensitive",
            detectEmails,
            detectPhones,
            detectSecrets,
            detectCards,
            customTerms: quotedTerms.length > 0 ? quotedTerms : undefined,
            scope,
            clipIds,
            effect,
            shape,
            strength: 0.85,
          }
        );
        continue;
      }
    }

    // 2. Cut / Remove time range ("cut from 5s to 8s", "remove 0:10 to 0:15")
    const cutMatch = clause.match(/\b(?:cut|remove|trim\s+out|delete)\s+(?:from\s+)?(\d+(?::\d+(?:\.\d+)?)?(?:\.\d+)?\s*(?:s|sec|secs|seconds?)?)\s*(?:to|-|–|until)\s*(\d+(?::\d+(?:\.\d+)?)?(?:\.\d+)?\s*(?:s|sec|secs|seconds?)?)/i);
    if (cutMatch) {
      const start = parseTimeToken(cutMatch[1]);
      const end = parseTimeToken(cutMatch[2]);
      if (start !== null && end !== null && end > start) {
        pushStep(`Cut timeline range ${start.toFixed(1)}s – ${end.toFixed(1)}s`, {
          type: "clip.cutRanges",
          ranges: [{ start, end }],
          label: `Cut ${start.toFixed(1)}s–${end.toFixed(1)}s`,
        });
        continue;
      }
    }

    // 3. Add Text / Title overlay
    const textMatch =
      clause.match(/\b(?:add|put|insert|place|create)\s+(?:a\s+)?(?:title|text|heading|caption\s+card|banner|label)\s*(?:saying|reading|with|:)?\s*["']([^"']+)["']/i) ??
      clause.match(/\b(?:title|text)\s*:\s*["']?([^"']+)["']?/i);
    if (textMatch) {
      const text = textMatch[1].trim();
      const rangeMatch = clause.match(/\bfrom\s+(\d+(?::\d+(?:\.\d+)?)?(?:\.\d+)?s?)\s+(?:to|-)\s+(\d+(?::\d+(?:\.\d+)?)?(?:\.\d+)?s?)/i);
      const atMatch = clause.match(/\bat\s+(\d+(?::\d+(?:\.\d+)?)?(?:\.\d+)?s?)\b/i);
      const startTime = rangeMatch
        ? parseTimeToken(rangeMatch[1]) ?? snapshot.playheadTime
        : atMatch
          ? parseTimeToken(atMatch[1]) ?? snapshot.playheadTime
          : snapshot.playheadTime;
      const endTime = rangeMatch
        ? parseTimeToken(rangeMatch[2]) ?? startTime + 4
        : Math.min(Math.max(snapshot.totalDuration, startTime + 4), startTime + 4);
      pushStep(`Add title "${text}" (${startTime.toFixed(1)}s–${endTime.toFixed(1)}s)`, {
        type: "overlay.addText",
        text,
        startTime,
        endTime,
        fontSize: 0.075,
        color: "#ffffff",
      });
      continue;
    }

    // 4. Playback speed change
    const speedMatch = clause.match(/\b(?:speed(?:\s+up)?|slow(?:\s+down)?|set\s+speed(?:\s+to)?)\b.*?(\d+(?:\.\d+)?)\s*[x×]/i);
    if (speedMatch) {
      const speed = Math.max(0.25, Math.min(8, parseFloat(speedMatch[1])));
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0) {
        pushStep(`Set speed to ${speed}× on ${clipIds.length} clip(s)`, {
          type: "clip.updateEffects",
          clipIds,
          patch: { speed },
        });
        continue;
      }
    }

    // 5. Transitions
    if (/\btransition/i.test(lower) || TRANSITION_ALIASES.some(([rx]) => rx.test(lower))) {
      const matched = TRANSITION_ALIASES.find(([rx]) => rx.test(lower));
      const type: TransitionType = matched ? matched[1] : "fade";
      const label = matched ? matched[2] : "Crossfade";
      const durMatch = lower.match(/(\d+(?:\.\d+)?)\s*s(?:ec)?\b/);
      const duration = durMatch ? Math.max(0.15, Math.min(2.5, parseFloat(durMatch[1]))) : 0.5;

      if (/\bintro\b/.test(lower)) {
        pushStep(`Set intro transition to ${label} (${duration}s)`, {
          type: "project.setEdgeTransition",
          edge: "intro",
          transition: { type, duration },
        });
        continue;
      }
      if (/\boutro\b/.test(lower)) {
        pushStep(`Set outro transition to ${label} (${duration}s)`, {
          type: "project.setEdgeTransition",
          edge: "outro",
          transition: { type, duration },
        });
        continue;
      }

      const targets = resolveTargetClipIds(clause, snapshot).filter(
        (id) => snapshot.clips[0]?.id !== id
      );
      if (targets.length > 0) {
        for (const clipId of targets) {
          const idx = snapshot.clips.findIndex((c) => c.id === clipId);
          pushStep(`Apply ${label} (${duration}s) into Clip ${idx + 1}`, {
            type: "clip.setTransition",
            clipId,
            transition: { type, duration },
          });
        }
        continue;
      } else if (snapshot.clips.length === 1) {
        pushStep(`Apply ${label} (${duration}s) intro transition`, {
          type: "project.setEdgeTransition",
          edge: "intro",
          transition: { type, duration },
        });
        continue;
      }
    }

    // 6. Creative 3D LUT Looks & Color Presets
    const matchedLook = LOOK_ALIASES.find(([rx]) => rx.test(lower));
    if (matchedLook) {
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0) {
        pushStep(`Apply "${matchedLook[2]}" look to ${clipIds.length} clip(s)`, {
          type: "clip.updateEffects",
          clipIds,
          patch: { grade: { look: { name: matchedLook[1], intensity: 0.75 } } },
        });
        continue;
      }
    }

    const matchedColor = COLOR_PRESET_ALIASES.find(([rx]) => rx.test(lower));
    if (matchedColor) {
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0) {
        pushStep(`Apply "${matchedColor[2]}" color preset to ${clipIds.length} clip(s)`, {
          type: "clip.updateEffects",
          clipIds,
          patch: { colorFilter: { preset: matchedColor[1], intensity: 0.75 } },
        });
        continue;
      }
    }

    // 7. Camera Motion (Ken Burns)
    const matchedMotion = MOTION_ALIASES.find(([rx]) => rx.test(lower));
    if (matchedMotion) {
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0) {
        pushStep(`Apply "${matchedMotion[2]}" camera motion to ${clipIds.length} clip(s)`, {
          type: "clip.updateEffects",
          clipIds,
          patch: { kenBurns: { preset: matchedMotion[1], intensity: 0.55 } },
        });
        continue;
      }
    }

    // 8. Mute / Unmute / Flip / Split / Duplicate / Delete Clip
    if (/\bunmute\b/.test(lower)) {
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0) {
        pushStep(`Unmute ${clipIds.length} clip(s)`, {
          type: "clip.updateEffects",
          clipIds,
          patch: { muted: false },
        });
        continue;
      }
    }
    if (/\bmute\b/.test(lower)) {
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0) {
        pushStep(`Mute ${clipIds.length} clip(s)`, {
          type: "clip.updateEffects",
          clipIds,
          patch: { muted: true },
        });
        continue;
      }
    }
    if (/\bflip\b|\bmirror\b/.test(lower)) {
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0) {
        pushStep(`Flip Clip horizontally`, { type: "clip.flipHorizontal", clipId: clipIds[0] });
        continue;
      }
    }
    if (/\bsplit\b/.test(lower)) {
      const atMatch = clause.match(/\bat\s+(\d+(?::\d+(?:\.\d+)?)?(?:\.\d+)?s?)\b/i);
      if (atMatch) {
        const t = parseTimeToken(atMatch[1]);
        if (t !== null) {
          pushStep(`Seek to ${t.toFixed(1)}s`, { type: "transport.seek", outputTime: t });
        }
      }
      pushStep("Split clip at playhead", { type: "clip.split" });
      continue;
    }
    if (/\bduplicate\b/.test(lower)) {
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0) {
        pushStep(`Duplicate ${clipIds.length} clip(s)`, { type: "clip.duplicate", clipIds });
        continue;
      }
    }
    if (/\bdelete\s+clip\b|\bremove\s+clip\b/.test(lower)) {
      const clipIds = resolveTargetClipIds(clause, snapshot);
      if (clipIds.length > 0 && clipIds.length < snapshot.clips.length) {
        pushStep(`Delete ${clipIds.length} clip(s)`, { type: "clip.delete", clipIds });
        continue;
      }
    }

    // 9. Custom Comparison / Explainer Scene OR Blank Motion Scene / Adjustment Layer
    const compareMatch = clause.match(/\b(?:create|build|make|add)\s+(?:an?\s+)?(?:explainer|comparison|custom)?\s*scene\s+(?:comparing|showing)\s+["']([^"']+)["']\s+(?:vs\.?|and|versus)\s+["']([^"']+)["']/i);
    if (compareMatch) {
      const leftLabel = compareMatch[1].trim();
      const rightLabel = compareMatch[2].trim();
      pushStep(`Create animated comparison scene "${leftLabel}" vs "${rightLabel}"`, {
        type: "overlay.createCustomScene",
        spec: {
          name: `${leftLabel} vs ${rightLabel}`,
          startTime: snapshot.playheadTime,
          background: { from: "#0f172a", to: "#1e1b4b", angle: 135 },
          elements: [
            { id: "head", kind: "text", text: `${leftLabel} vs ${rightLabel}`, x: 0.1, y: 0.12, width: 0.8, height: 0.12, fontSize: 64, color: "#f8fafc", visible: true },
            { id: "leftCard", kind: "text", text: leftLabel, x: 0.08, y: 0.34, width: 0.38, height: 0.42, fontSize: 44, color: "#f8fafc", backgroundColor: "#1e293b", cornerStyle: "rounded", visible: false },
            { id: "rightCard", kind: "text", text: rightLabel, x: 0.54, y: 0.34, width: 0.38, height: 0.42, fontSize: 44, color: "#0f172a", backgroundColor: "#38bdf8", cornerStyle: "rounded", visible: false },
          ],
          beats: [
            { hold: 0.8 },
            { hold: 1.2, revealIds: ["leftCard"] },
            { hold: 2.0, revealIds: ["rightCard"] },
          ],
        },
      });
      continue;
    }
    if (/\b(?:add|insert|create)\s+(?:a\s+)?(?:motion\s+)?scene\b/.test(lower)) {
      pushStep("Insert Motion Scene at playhead", { type: "overlay.addScene" });
      continue;
    }
    if (/\b(?:add|insert|create)\s+(?:an?\s+)?adjustment\s+layer\b/.test(lower)) {
      pushStep("Add Adjustment Layer at playhead", { type: "overlay.addAdjustment" });
      continue;
    }

    // 9b. Timeline Markers ("add marker 'Hook' at 5s", "drop amber marker")
    if (/\b(?:add|drop|place|set)\s+(?:a\s+)?(?:(?:sky|blue|amber|yellow|gold|emerald|green|rose|red)\s+)?marker\b/.test(lower)) {
      const quoted = clause.match(/["“]([^"”]+)["”]/);
      const timeMatch = clause.match(/\bat\s+(\d+(?::\d+(?:\.\d+)?)?(?:\.\d+)?s?)\b/i);
      const t = timeMatch ? parseTimeToken(timeMatch[1]) : null;
      const color: "sky" | "amber" | "emerald" | "rose" =
        /\b(?:amber|yellow|gold|hook)\b/.test(lower)
          ? "amber"
          : /\b(?:emerald|green|b-?roll)\b/.test(lower)
            ? "emerald"
            : /\b(?:rose|red|fix|todo)\b/.test(lower)
              ? "rose"
              : "sky";
      const label = quoted?.[1]?.trim() || "";
      pushStep(
        `Add ${color} marker${label ? ` "${label}"` : ""}${t != null ? ` at ${t.toFixed(1)}s` : " at playhead"}`,
        { type: "marker.add", ...(t != null ? { time: t } : {}), ...(label ? { label } : {}), color }
      );
      continue;
    }

    // 10. Seek / Jump
    const seekMatch = clause.match(/\b(?:seek|jump|go)\s+(?:to\s+)?(\d+(?::\d+(?:\.\d+)?)?(?:\.\d+)?s?)\b/i);
    if (seekMatch) {
      const t = parseTimeToken(seekMatch[1]);
      if (t !== null) {
        pushStep(`Seek playhead to ${t.toFixed(1)}s`, { type: "transport.seek", outputTime: t });
        continue;
      }
    }

    // 11. Smart Studio Panels & Export
    if (/\bshort|reel|tiktok|9:16\b/.test(lower)) {
      pushStep("Open Make It a Short (9:16)", { type: "panel.open", panel: "shorts" });
      continue;
    }
    if (/\bcaptions?|subtitles?\b/.test(lower)) {
      // Detect whether the user wants automatic Whisper transcription & stylish placement
      // (e.g. "Apply caption from the video audio and apply a stylish caption at the best location")
      // vs merely opening the Captions panel.
      const onlyOpen = /^\s*(?:open|show)\s+(?:auto\s+)?(?:captions?|subtitles?)\s*$/i.test(clause);
      if (onlyOpen) {
        pushStep("Open Auto Captions", { type: "panel.open", panel: "captions" });
        continue;
      }
      const preset: CaptionStylePreset = /\bneon\b/.test(lower)
        ? "neon"
        : /\bcomic\b/.test(lower)
          ? "comic"
          : /\bbubble\b/.test(lower)
            ? "bubble"
            : /\btypewriter\b/.test(lower)
              ? "typewriter"
              : /\bcard\b|\bbox\b/.test(lower)
                ? "card"
                : /\boutline\b/.test(lower)
                  ? "outline"
                  : /\bclean\b|\bminimal\b/.test(lower)
                    ? "clean"
                    : /\bclassic\b|\bnetflix\b|\bcinema\b/.test(lower)
                      ? "classic"
                      : /\bhighlight\b|\bkaraoke\b/.test(lower)
                        ? "highlight"
                        : "pop";
      const position: CaptionPosition = /\btop\b/.test(lower)
        ? "top"
        : /\bmiddle\b|\bcenter\b|\bcentre\b/.test(lower)
          ? "middle"
          : "bottom";
      const emphasisColor = /\bcyan|blue\b/.test(lower)
        ? "#38bdf8"
        : /\bpink|magenta\b/.test(lower)
          ? "#f472b6"
          : /\bgreen|emerald\b/.test(lower)
            ? "#34d399"
            : "#fde047";
      const captionCmd: EditorCommand = {
        type: "captions.autoGenerateAndStyle",
        language: "auto",
        preset,
        position,
        offset: position === "bottom" ? 0.14 : 0.1,
        emphasis: true,
        emphasisColor,
        maxWordsPerLine: 4,
      };
      // Coalesce compound caption clauses (e.g. "apply caption from audio AND apply stylish caption...")
      // into a single combined offline Whisper + styling step so the plan stays clean and atomic.
      const existingCaptionStep = steps.find((s) => s.command.type === "captions.autoGenerateAndStyle");
      if (existingCaptionStep && existingCaptionStep.command.type === "captions.autoGenerateAndStyle") {
        existingCaptionStep.command = {
          ...existingCaptionStep.command,
          ...(preset !== "pop" || /\bstylish|pop|modern|viral|clean|neon|outline|card|classic|highlight|bubble|comic|typewriter\b/.test(lower)
            ? { preset }
            : {}),
          ...(position !== "bottom" || /\btop|middle|center|bottom|best\s+location|safe\b/.test(lower)
            ? { position, offset: position === "bottom" ? 0.14 : 0.1 }
            : {}),
          emphasisColor,
        };
        existingCaptionStep.description = `Auto-transcribe audio offline (Whisper) & apply "${existingCaptionStep.command.preset}" captions at ${existingCaptionStep.command.position} safe zone`;
      } else {
        pushStep(
          `Auto-transcribe audio offline (Whisper) & apply "${preset}" captions at ${position} safe zone`,
          captionCmd
        );
      }
      continue;
    }
    if (/\btranscript\b/.test(lower)) {
      pushStep("Open Transcript Editor", { type: "panel.open", panel: "transcript" });
      continue;
    }
    if (/\bstudio\s*polish\b|\bpolish\s+(?:the\s+)?video\b/.test(lower)) {
      pushStep("Open 1-Click Studio Polish", { type: "panel.open", panel: "studio-polish" });
      continue;
    }
    if (/\bsound\s*pro\b|\bpolish\s+audio\b|\bclean\s+voice\b/.test(lower)) {
      pushStep("Open 1-Click Make It Sound Pro", { type: "panel.open", panel: "sound-pro" });
      continue;
    }
    if (/\bscreen\s*style\b|\bwallpaper\b|\bcursor\b/.test(lower)) {
      pushStep("Open Screen Style", { type: "panel.open", panel: "screen-style" });
      continue;
    }
    if (/\bai\s*voice\b|\bvoiceover\b|\btts\b|\bnarrat/.test(lower)) {
      pushStep("Open AI Voiceover (Kokoro-82M)", { type: "panel.open", panel: "ai-voice" });
      continue;
    }
    if (/\bauto[\s-]*zoom\b/.test(lower)) {
      pushStep("Run Auto-Zoom on clicks", { type: "panel.open", panel: "auto-zoom" });
      continue;
    }
    if (/\bsilence\b|\bdead\s*air\b|\bpauses?\b/.test(lower)) {
      pushStep("Open Trim Silence", { type: "panel.open", panel: "silence" });
      continue;
    }
    if (/\bexport\b|\brender\b/.test(lower)) {
      pushStep("Export edited video", { type: "project.export" });
      continue;
    }

    warnings.push(`Could not map "${clause}" offline — connect Gemini, Claude, OpenAI, or Ollama for open-ended reasoning.`);
  }

  return {
    id: `plan_${++planSeq}_${Date.now()}`,
    prompt,
    summary:
      steps.length > 0
        ? `Planned ${steps.length} edit step${steps.length === 1 ? "" : "s"} offline`
        : "No offline edits matched — try a specific command or connect an AI model",
    provider: "local",
    createdAt: Date.now(),
    steps,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
