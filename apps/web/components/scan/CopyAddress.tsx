"use client";
import { useEffect, useRef, useState } from "react";
import { ADDRESS } from "@/lib/copy/score";
import { CheckIcon, CloseIcon, CopyIcon } from "@/components/ui/icons";
import c from "./home-list.module.css";

type State = "idle" | "copied" | "failed";

/**
 * A small button that copies a coin's whole address (spec S1.2). Its icon is small and its hit area is a full target
 * (44px, 40px under a fine pointer), drawn past the icon by an ::after that stays off the name's link. The three icons
 * stay in the DOM, stacked, and the state picks which shows. What happened is said once, in the list's own status
 * line (`say`), not in a live region per tile.
 */
export function CopyAddress({ address, coin, say }: { address: string; coin: string; say: (line: string) => void }) {
  const [state, setState] = useState<State>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    let next: State = "copied";
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      next = "failed";
    }
    setState(next);
    say(next === "copied" ? ADDRESS.copiedSpoken(coin) : ADDRESS.failed);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  };
  return (
    <button type="button" className={c.copy} onClick={copy} aria-label={ADDRESS.copy(coin)} title={state === "copied" ? ADDRESS.copied : state === "failed" ? ADDRESS.failed : undefined} data-state={state}>
      <span className={c.copyIcons} aria-hidden="true">
        <CopyIcon className={c.copyIcon} data-on={state === "idle" ? "" : undefined} />
        <CheckIcon className={c.copyIcon} data-on={state === "copied" ? "" : undefined} />
        <CloseIcon className={c.copyIcon} data-on={state === "failed" ? "" : undefined} />
      </span>
    </button>
  );
}
