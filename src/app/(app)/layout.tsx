"use client";
import type { ReactNode } from "react";
import { Shell } from "@/components/Shell";
import { SignIn } from "@/components/SignIn";
import { VeyraProvider } from "@/lib/store";

export default function AppLayout({ children }: { children: ReactNode }) {
  return <VeyraProvider signIn={<SignIn />} splash={<main className="center"><p role="status">Opening your records…</p></main>}><Shell>{children}</Shell></VeyraProvider>;
}
