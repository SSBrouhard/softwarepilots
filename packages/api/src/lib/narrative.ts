import { requestTutor } from "./openai";
/**
 * Narrative generation for progress summaries.
 *
 * Builds a prompt and calls OpenAI to produce a human-readable narrative
 * summarizing the learner's curriculum progress.
 */


/* ---- Types ---- */

export interface ProgressStats {
  completed: number;
  in_progress: number;
  paused: number;
  not_started: number;
  total: number;
}

export interface SectionProgressData {
  section_id: string;
  title: string;
  status: string;
  understanding_level?: string;
  concepts: Record<
    string,
    { level: string; review_count: number }
  >;
}

/* ---- Prompt builder ---- */

/**
 * Builds a OpenAI prompt for narrative generation from progress data.
 */
export function buildNarrativePrompt(
  progressData: SectionProgressData[],
  stats: ProgressStats,
  dueConceptsCount: number,
  instructions: string
): string {
  const lines: string[] = [];

  lines.push(instructions);
  lines.push("");
  lines.push("## Progress Data");
  lines.push(`Completed sections: ${stats.completed} of ${stats.total}`);
  lines.push(`In progress: ${stats.in_progress}`);
  lines.push(`Not started: ${stats.not_started}`);
  lines.push(`Concepts due for review: ${dueConceptsCount}`);

  if (stats.paused > 0) {
    lines.push(`Paused: ${stats.paused}`);
  }

  const strongest: string[] = [];
  const struggling: string[] = [];

  for (const section of progressData) {
    if (section.status === "completed") {
      const conceptEntries = Object.entries(section.concepts);
      const strongConcepts = conceptEntries.filter(
        ([, c]) => c.level === "solid" || c.level === "strong"
      );
      for (const [name] of strongConcepts) {
        strongest.push(name);
      }
    }

    if (section.status === "in_progress") {
      const conceptEntries = Object.entries(section.concepts);
      const weakConcepts = conceptEntries.filter(
        ([, c]) => c.level === "emerging"
      );
      for (const [name] of weakConcepts) {
        struggling.push(name);
      }
    }
  }

  if (strongest.length > 0) {
    lines.push(`Strongest areas: ${strongest.join(", ")}`);
  }
  if (struggling.length > 0) {
    lines.push(`Areas needing work: ${struggling.join(", ")}`);
  }

  return lines.join("\n");
}

export async function generateNarrative(
  apiKey: string,
  model: string,
  prompt: string
): Promise<string> {
  const data = await requestTutor(apiKey, model, { contents: [{ role: "user", parts: [{ text: prompt }] }], maxTokens: 300 });
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;

  if (!text) {
    throw new Error("No text in OpenAI response");
  }

  return text.trim();
}
