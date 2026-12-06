import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";

const known = new Set(wordlist);

/** Lower cases and drops everything that cannot be part of a word. */
const clean = (v: string) => v.toLowerCase().replace(/[^a-z]/g, "");

/** Splits pasted text into words, ignoring numbering and spacing. */
const split = (v: string) => v.toLowerCase().split(/[^a-z]+/).filter(Boolean);

/**
 * One box per word. `slots` are the word positions shown, from 0; `values` line up with them.
 * Pasting several words into a box fills it and the boxes after it. Space or Enter moves on,
 * Backspace in an empty box moves back. A word not on the list is outlined once its box is left.
 * With `checksum`, a full set of valid words that do not fit together is named too.
 */
export function WordBoxes({
  slots,
  values,
  onChange,
  checksum = false,
  onLast,
}: {
  slots: number[];
  values: string[];
  onChange(values: string[]): void;
  checksum?: boolean;
  /** Enter in the last box. */
  onLast?(): void;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const [left, setLeft] = useState<Set<number>>(new Set());
  const focus = (i: number) => refs.current[Math.max(0, Math.min(i, slots.length - 1))]?.focus();

  const fill = (from: number, words: string[]) => {
    const next = [...values];
    words.slice(0, slots.length - from).forEach((w, k) => (next[from + k] = w));
    onChange(next);
    setLeft((s) => new Set([...s, ...words.map((_, k) => from + k).filter((i) => i < slots.length)]));
    focus(from + words.length);
  };

  const onPaste = (i: number, e: ClipboardEvent<HTMLInputElement>) => {
    const words = split(e.clipboardData.getData("text"));
    if (words.length < 2) return;
    e.preventDefault();
    fill(i, words);
  };

  const onKey = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      if (e.key === "Enter" && i === slots.length - 1) onLast?.();
      else focus(i + 1);
    } else if (e.key === "Backspace" && values[i] === "" && i > 0) {
      e.preventDefault();
      focus(i - 1);
    }
  };

  const bad = (i: number) => left.has(i) && values[i] !== "" && !known.has(values[i]);
  const firstBad = values.findIndex((_, i) => bad(i));
  const full = values.length === slots.length && values.every((w) => known.has(w));
  const problem =
    firstBad >= 0
      ? `Word ${slots[firstBad] + 1} is not in the word list.`
      : checksum && full && !validateMnemonic(values.join(" "), wordlist)
        ? "The words do not match each other, check for a typo."
        : null;

  return (
    <div className="wbox-wrap">
      <div className="wbox">
        {slots.map((slot, i) => (
          <label key={slot} className={`wb ${bad(i) ? "bad" : ""}`}>
            <span className="wb-n" aria-hidden="true">
              {slot + 1}
            </span>
            <input
              ref={(el) => (refs.current[i] = el)}
              className="mono"
              aria-label={`Word ${slot + 1}`}
              aria-invalid={bad(i)}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={values[i] ?? ""}
              onChange={(e) => {
                const words = split(e.target.value);
                if (words.length > 1) return fill(i, words);
                const next = [...values];
                next[i] = clean(e.target.value);
                onChange(next);
              }}
              onPaste={(e) => onPaste(i, e)}
              onKeyDown={(e) => onKey(i, e)}
              onBlur={() => setLeft((s) => (s.has(i) ? s : new Set(s).add(i)))}
            />
          </label>
        ))}
      </div>
      <p className="err wbox-err" role="alert">
        {problem}
      </p>
    </div>
  );
}
