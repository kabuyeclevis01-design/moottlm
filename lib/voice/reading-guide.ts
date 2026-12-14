import { create } from "zustand";

type Cursor = { words: string[]; index: number };
export const useSpokenWord = create<{ cursor: Cursor | null }>(() => ({ cursor: null }));

export function highlightWord(words: string[], index: number) {
  const current = useSpokenWord.getState().cursor;
  if (current?.words !== words || current.index !== index) {
    useSpokenWord.setState({ cursor: { words, index } });
  }
}

export function clearHighlight(words?: string[]) {
  if (!words || words === useSpokenWord.getState().cursor?.words) {
    useSpokenWord.setState({ cursor: null });
  }
}
