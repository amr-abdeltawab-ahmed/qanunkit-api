import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const fixturePath = (rel: string): string => fileURLToPath(new URL(`../fixtures/${rel}`, import.meta.url));

export const loadJson = <T = unknown>(rel: string): T => JSON.parse(readFileSync(fixturePath(rel), "utf8")) as T;

export interface NcarEnvelope<T> {
  data: T;
  status: number;
  messages: unknown;
  dataLength?: number | string;
}
