"use client";
import { createContext, useContext } from "react";

/** The how panel's two views while the coin scanner is on (HowViews): the story of the fees, and home's old pitch. */
export type HowView = "story" | "pitch";

/**
 * Which view of the how panel shows. The story reads it, so its arrow keys and its timeline act only while it shows.
 * With the scanner off the panel has only the story, and this stays "story".
 */
export const HowViewContext = createContext<HowView>("story");
export const useHowView = () => useContext(HowViewContext);
