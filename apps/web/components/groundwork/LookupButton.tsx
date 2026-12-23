"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { LOOKUP_ASK } from "@/lib/copy/groundwork-screens-report";
import { askForRead, type LookupAnswer } from "./actions";
import c from "./report.module.css";

/**
 * Asks the index to read a token it does not hold, and says what came of it. Once the address is queued or known the
 * button stays in its place, marked unavailable, so the keyboard's focus is never dropped; any other answer can be
 * tried again. An address the index turned out to hold asks the page for a fresh read.
 */
export function LookupButton({ mint }: { mint: string }) {
  const router = useRouter();
  const [answer, setAnswer] = useState<LookupAnswer | null>(null);
  const [pending, start] = useTransition();
  const done = answer?.state === "queued" || answer?.state === "known";
  const ask = () => {
    if (pending || done) return;
    start(async () => {
      let next: LookupAnswer;
      try {
        next = await askForRead(mint);
      } catch {
        next = { state: "failed", line: LOOKUP_ASK.failed };
      }
      setAnswer(next);
      if (next.state === "known") router.refresh();
    });
  };
  return (
    <div className={c.lookup}>
      <Button size="s" onClick={ask} aria-disabled={pending || done ? "true" : undefined}>{pending ? LOOKUP_ASK.asking : LOOKUP_ASK.ask}</Button>
      <p className={c.lookupSaid} role="status">{pending ? "" : answer?.line}</p>
    </div>
  );
}
