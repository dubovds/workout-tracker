import { getSupabaseClient } from "./supabase";
import { normalizeExerciseName } from "./utils";

export type ExerciseWeights = Readonly<{
  workingWeight: number | null;
  maxWeight: number | null;
  lastReps: number | null;
}>;

type WeightsBatchRow = {
  exercise_name: string;
  working_weight: number | null;
  max_weight: number | null;
  last_reps: number | null;
};

type ExerciseWithSetsRow = {
  id: string;
  name: string;
  created_at: string;
  sets:
    | Array<{
        id: string;
        weight: number | null;
        reps: number | null;
        created_at: string;
      }>
    | null;
};

function isWeightsBatchRow(value: unknown): value is WeightsBatchRow {
  if (!value || typeof value !== "object") {
    return false;
  }

  const row = value as Record<string, unknown>;
  const hasStringName = typeof row.exercise_name === "string";
  const hasValidWorkingWeight =
    row.working_weight === null || row.working_weight === undefined || Number.isFinite(Number(row.working_weight));
  const hasValidMaxWeight =
    row.max_weight === null || row.max_weight === undefined || Number.isFinite(Number(row.max_weight));
  const hasValidLastReps =
    row.last_reps === null || row.last_reps === undefined || Number.isFinite(Number(row.last_reps));

  return hasStringName && hasValidWorkingWeight && hasValidMaxWeight && hasValidLastReps;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function isExerciseWithSetsRow(value: unknown): value is ExerciseWithSetsRow {
  if (!value || typeof value !== "object") {
    return false;
  }

  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string" ||
    typeof row.name !== "string" ||
    typeof row.created_at !== "string"
  ) {
    return false;
  }

  if (row.sets === null || row.sets === undefined) {
    return true;
  }

  if (!Array.isArray(row.sets)) {
    return false;
  }

  return row.sets.every((setValue) => {
    if (!setValue || typeof setValue !== "object") {
      return false;
    }
    const setRow = setValue as Record<string, unknown>;
    const hasId = typeof setRow.id === "string";
    const hasCreatedAt = typeof setRow.created_at === "string";
    const hasValidWeight =
      setRow.weight === null ||
      setRow.weight === undefined ||
      Number.isFinite(Number(setRow.weight));
    const hasValidReps =
      setRow.reps === null ||
      setRow.reps === undefined ||
      Number.isFinite(Number(setRow.reps));

    return hasId && hasCreatedAt && hasValidWeight && hasValidReps;
  });
}

function computeSummaryFromSets(
  sets: ReadonlyArray<{
    weight: number | null;
    reps: number | null;
    created_at: string;
    id: string;
  }>
): ExerciseWeights {
  if (sets.length === 0) {
    return {
      workingWeight: null,
      maxWeight: null,
      lastReps: null,
    };
  }

  const withWeights = sets
    .map((set) => ({
      weight: toNullableNumber(set.weight),
      reps: toNullableNumber(set.reps),
      createdAt: set.created_at,
      id: set.id,
    }))
    .filter((set) => set.weight !== null) as Array<{
    weight: number;
    reps: number | null;
    createdAt: string;
    id: string;
  }>;

  if (withWeights.length === 0) {
    return {
      workingWeight: null,
      maxWeight: null,
      lastReps: null,
    };
  }

  const maxWeight = withWeights.reduce(
    (max, current) => Math.max(max, current.weight),
    Number.NEGATIVE_INFINITY
  );

  const frequencies = new Map<number, number>();
  for (const set of withWeights) {
    frequencies.set(set.weight, (frequencies.get(set.weight) ?? 0) + 1);
  }

  let workingWeight = withWeights[0].weight;
  let bestFreq = frequencies.get(workingWeight) ?? 0;
  for (const [weight, freq] of frequencies.entries()) {
    if (freq > bestFreq || (freq === bestFreq && weight > workingWeight)) {
      workingWeight = weight;
      bestFreq = freq;
    }
  }

  const lastSet = withWeights.reduce((latest, current) => {
    if (current.createdAt > latest.createdAt) return current;
    if (current.createdAt === latest.createdAt && current.id > latest.id) return current;
    return latest;
  }, withWeights[0]);

  return {
    workingWeight,
    maxWeight,
    lastReps: lastSet.reps,
  };
}

async function getLastExerciseWeightsBatchFallback(
  normalizedNames: ReadonlyArray<string>
): Promise<Record<string, ExerciseWeights>> {
  const supabase = getSupabaseClient();

  const { data, error } = await supabase
    .from("exercises")
    .select("id,name,created_at,sets(id,weight,reps,created_at)")
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(error.message ?? "Failed to load exercise weights.");
  }

  if (!Array.isArray(data)) {
    throw new Error("Unexpected response format while loading exercise weights.");
  }

  const rows = data.filter(isExerciseWithSetsRow);
  if (rows.length !== data.length) {
    throw new Error("Unexpected row format while loading exercise weights.");
  }

  const namesSet = new Set(normalizedNames);
  const latestByName = new Map<string, ExerciseWithSetsRow>();
  for (const row of rows) {
    const normalizedName = normalizeExerciseName(row.name).toLowerCase();
    if (!normalizedName || !namesSet.has(normalizedName)) {
      continue;
    }
    if (!latestByName.has(normalizedName)) {
      latestByName.set(normalizedName, row);
    }
  }

  const byName: Record<string, ExerciseWeights> = {};
  for (const [name, exercise] of latestByName.entries()) {
    const sets = Array.isArray(exercise.sets) ? exercise.sets : [];
    byName[name] = computeSummaryFromSets(sets);
  }

  return byName;
}

export async function getLastExerciseWeightsBatch(
  exerciseNames: ReadonlyArray<string>
): Promise<Record<string, ExerciseWeights>> {
  const normalizedNames = Array.from(
    new Set(
      exerciseNames
        .map((name) => normalizeExerciseName(name).toLowerCase())
        .filter((name) => name.length > 0)
    )
  );

  if (normalizedNames.length === 0) {
    return {};
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc("get_last_exercise_weights_batch", {
    p_exercise_names: normalizedNames,
  });

  if (error) {
    return getLastExerciseWeightsBatchFallback(normalizedNames);
  }

  if (!Array.isArray(data)) {
    throw new Error("Unexpected response format while loading exercise weights.");
  }

  const rows = data.filter(isWeightsBatchRow);
  if (rows.length !== data.length) {
    throw new Error("Unexpected row format while loading exercise weights.");
  }
  const byName: Record<string, ExerciseWeights> = {};

  for (const row of rows) {
    const normalizedName = normalizeExerciseName(String(row.exercise_name ?? "")).toLowerCase();
    if (!normalizedName) continue;
    byName[normalizedName] = {
      workingWeight: toNullableNumber(row.working_weight),
      maxWeight: toNullableNumber(row.max_weight),
      lastReps: toNullableNumber(row.last_reps),
    };
  }

  return byName;
}
