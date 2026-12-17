import type { Combo } from "./combos.ts";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";

export type Skill = {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
};

export type PickerTab = "skills" | "models" | "combos" | "thinking";

export type PickerResult =
  | { type: "skill"; skill: Skill }
  | { type: "model"; model: Model<Api>; saveDefault?: boolean }
  | { type: "combo"; combo: Combo }
  | { type: "manageCombo"; combo?: Combo; remove?: boolean }
  | { type: "thinking"; level: ModelThinkingLevel; saveDefault?: boolean };

export type PickerTheme = {
  bold(text: string): string;
  fg(color: string, text: string): string;
};
