"use client";
import { createContext, useContext } from "react";

/**
 * Whether the coin board is on screen, for a place that holds it outside home. Null (the default): the board is on
 * home, and it is on screen while home is (useBoardPulse reads the panel). With the coin scanner switched on, the
 * board sits in the how panel's "wat is this" view (by the owner's decision of 2026-12-09), which says here when that
 * view is the one shown.
 */
export const BoardShown = createContext<boolean | null>(null);
export const useBoardShown = () => useContext(BoardShown);
