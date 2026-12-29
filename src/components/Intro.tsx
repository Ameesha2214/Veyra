import type { ReactNode } from "react";

/** The mint opening screen shared by sign-in and welcome. */
export const Intro = ({ title, text, children }: { title: string; text: string; children: ReactNode }) => (
  <main className="intro">
    <header className="intro-lead"><img src="/icon.svg" alt="" /><p className="name">Veyra</p><h1>{title}</h1><p>{text}</p></header>
    <div className="intro-body"><div className="stack">{children}</div></div>
  </main>
);
