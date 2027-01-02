// components/Modals/GrammarSettingsTab.tsx
//
// Offline Proofreader & Grammar settings powered by harper-core. Lets the user toggle real-time
// proofreading globally, choose their English dialect (US/UK/CA/AU/IN), test suggestions live, and
// manage their persistent personal dictionary across Docs, Copy Text OCR, Board, Whiteboard, and
// Video Captions.
import React, { useEffect, useState } from "react";
import { IoAdd, IoBookOutline, IoCheckmarkCircleOutline, IoClose, IoSparklesOutline } from "react-icons/io5";
import { AppSettings } from "../../utils/appSettings";
import {
  addGrammarDictionaryWord,
  GRAMMAR_DIALECTS,
  GRAMMAR_DICT_CHANGED_EVENT,
  listGrammarDictionary,
  removeGrammarDictionaryWord,
  type GrammarDialect,
} from "../../utils/grammarCheck";
import GrammarHighlightedField from "../common/GrammarHighlightedField";
import {
  SettingsCard,
  SettingsRow,
  SettingsToggleRow,
  settingsInputClass,
  settingsSelectClass,
} from "./SettingsPrimitives";

interface GrammarSettingsTabProps {
  settings: AppSettings;
  update: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

const DEMO_TEXT = "This is an quick test with a speling mistak, so you can try click-to-fix right here.";

const GrammarSettingsTab: React.FC<GrammarSettingsTabProps> = ({ settings, update }) => {
  const [words, setWords] = useState<string[]>([]);
  const [newWord, setNewWord] = useState("");
  const [loadingDict, setLoadingDict] = useState(true);
  const [demoText, setDemoText] = useState(DEMO_TEXT);

  const refreshDict = async () => {
    try {
      const list = await listGrammarDictionary();
      setWords(list);
    } finally {
      setLoadingDict(false);
    }
  };

  useEffect(() => {
    void refreshDict();
    const onChanged = () => void refreshDict();
    window.addEventListener(GRAMMAR_DICT_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(GRAMMAR_DICT_CHANGED_EVENT, onChanged);
  }, []);

  const handleAddWord = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newWord.trim();
    if (!trimmed) return;
    await addGrammarDictionaryWord(trimmed);
    setNewWord("");
    void refreshDict();
  };

  const handleRemoveWord = async (word: string) => {
    await removeGrammarDictionaryWord(word);
    void refreshDict();
  };

  return (
    <div className="flex flex-col gap-4">
      <SettingsCard title="Offline Proofreader (Harper)" icon={<IoCheckmarkCircleOutline size={14} />}>
        <SettingsToggleRow
          label="Enable offline grammar & spell checking"
          hint="Checks spelling, grammar, punctuation, and clarity locally in milliseconds across Docs, Copy Text (Screen & Image OCR), Design Board, Whiteboard, and Video Captions. Nothing ever leaves your device."
          checked={settings.grammarCheckEnabled}
          onChange={(v) => update("grammarCheckEnabled", v)}
        />
        <SettingsRow
          label="English dialect"
          hint="Controls regional spelling rules (e.g., color vs. colour, organize vs. organise)."
        >
          <select
            className={settingsSelectClass}
            value={settings.grammarDialect}
            disabled={!settings.grammarCheckEnabled}
            onChange={(e) => update("grammarDialect", e.target.value as GrammarDialect)}
          >
            {GRAMMAR_DIALECTS.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        </SettingsRow>
      </SettingsCard>

      <SettingsCard title="Personal Dictionary" icon={<IoBookOutline size={14} />} padded>
        <p className="text-[12px] text-neutral-500 dark:text-neutral-400 leading-relaxed mb-3">
          Words saved here are recognized across every workspace and also help Screen &amp; Image OCR score and heal split words accurately.
        </p>

        <form onSubmit={(e) => void handleAddWord(e)} className="flex items-center gap-2 mb-3">
          <input
            type="text"
            value={newWord}
            onChange={(e) => setNewWord(e.target.value)}
            placeholder="Add a custom word, name, or acronym…"
            className={`${settingsInputClass} flex-1`}
          />
          <button
            type="submit"
            disabled={!newWord.trim()}
            className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors disabled:opacity-40"
          >
            <IoAdd size={14} />
            Add word
          </button>
        </form>

        {loadingDict ? (
          <div className="text-xs text-neutral-400 py-2">Loading dictionary…</div>
        ) : words.length === 0 ? (
          <div className="text-xs text-neutral-400 dark:text-neutral-500 py-2 px-3 rounded-lg border border-dashed border-neutral-200 dark:border-neutral-800">
            No custom words yet. Add technical terms above or click &ldquo;Add to dictionary&rdquo; on any underline.
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
            {words.map((word) => (
              <span
                key={word}
                className="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-1 rounded-full text-xs font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 border border-neutral-200/80 dark:border-neutral-700"
              >
                <span>{word}</span>
                <button
                  type="button"
                  onClick={() => void handleRemoveWord(word)}
                  title={`Remove "${word}"`}
                  className="p-0.5 rounded-full text-neutral-400 hover:text-red-500 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                >
                  <IoClose size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </SettingsCard>

      {settings.grammarCheckEnabled && (
        <SettingsCard title="Live Playground" icon={<IoSparklesOutline size={14} />} padded>
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11.5px] text-neutral-500 dark:text-neutral-400">
              Click any wavy underline below to inspect or apply a suggestion.
            </span>
            {demoText !== DEMO_TEXT && (
              <button
                type="button"
                onClick={() => setDemoText(DEMO_TEXT)}
                className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                Reset sample
              </button>
            )}
          </div>
          <GrammarHighlightedField
            value={demoText}
            onChange={setDemoText}
            dialect={settings.grammarDialect}
            surface="auto"
            rows={2}
          />
        </SettingsCard>
      )}
    </div>
  );
};

export default GrammarSettingsTab;
