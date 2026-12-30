"use client";
import { useEffect, useRef, useState } from "react";
import { getHostRuntime } from "@/lib/host-runtime";

/** Why a file does not play: YouEye does not let the page play it (before 0.14), or the browser does not know the format. */
export type PlayProblem = "host" | "format";

/** An address of a file the page holds, for as long as it shows it. */
export function useBlobAddress(file: Blob | null): string {
  const [address, setAddress] = useState("");
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setAddress(url);
    return () => { setAddress(""); URL.revokeObjectURL(url); };
  }, [file]);
  return address;
}

export function Player({ kind, address, label, onProblem }: { kind: "sound" | "video"; address: string; label: string; onProblem: (problem: PlayProblem) => void }) {
  const refused = useRef(false);
  useEffect(() => {
    const note = (event: SecurityPolicyViolationEvent) => {
      if (event.effectiveDirective !== "media-src") return;
      refused.current = true;
      onProblem(getHostRuntime() ? "host" : "format");
    };
    document.addEventListener("securitypolicyviolation", note);
    return () => document.removeEventListener("securitypolicyviolation", note);
  }, [onProblem]);
  const failed = () => { if (!refused.current) onProblem("format"); };
  return kind === "sound" ? <audio controls src={address} aria-label={label} onError={failed} /> : <video controls playsInline src={address} aria-label={label} onError={failed} />;
}
