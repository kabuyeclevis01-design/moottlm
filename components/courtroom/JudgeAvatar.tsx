"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import Image from "next/image";
import { clearHighlight } from "@/lib/voice/reading-guide";
import { abortAllSpeech, speakAloud } from "@/lib/voice/tts";

export type JudgeAvatarHandle = {
  say(text: string | AsyncIterable<string>, options?: { delayMs?: number; voice?: string; requirePlayback?: boolean }): Promise<void>;
  setMood(mood: "neutral" | "happy" | "angry" | "sad"): void;
  stop(): void;
};

type Props = {
  onReady?: () => void;
  onProgress?: (label: string) => void;
  onError?: (message: string) => void;
};

/** A reliable courtroom portrait; speech and timed word highlighting share the court's audio engine. */
export const JudgeAvatar = forwardRef<JudgeAvatarHandle, Props>(
  function JudgeAvatar({ onReady }, ref) {
    const speechControllerRef = useRef<AbortController | null>(null);

    useEffect(() => {
      onReady?.();
      return () => {
        speechControllerRef.current?.abort();
        abortAllSpeech();
      };
      // The readiness callback is only for this mount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useImperativeHandle(ref, () => ({
      async say(text, options) {
        speechControllerRef.current?.abort();
        const controller = new AbortController();
        speechControllerRef.current = controller;
        if (options?.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        if (controller.signal.aborted) return;
        const played = await speakAloud(text, options?.voice ?? "frost", controller.signal);
        if (!controller.signal.aborted && !played && options?.requirePlayback) {
          throw new Error("Judge audio unavailable");
        }
      },
      setMood() {},
      stop() {
        speechControllerRef.current?.abort();
        abortAllSpeech();
        clearHighlight();
      },
    }));

    return (
      <div className="relative h-full w-full overflow-hidden bg-[#2b1d14]">
        <Image
          src="/avatars/judge-portrait.jpg"
          alt="Judge in a white judicial wig and black robe, seated with a gavel"
          fill
          priority
          className="object-contain object-bottom"
          sizes="(max-width: 768px) 100vw, 50vw"
        />
      </div>
    );
  }
);
