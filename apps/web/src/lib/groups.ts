import type { ModelKind } from "./model-kind";

export interface GroupSummary {
  id: string;
  name: string;
  isDefault: boolean;
  position: number;
  entryCount: number;
  enabledEntryCount: number;
  /** How many models that are on each job has. */
  kindCounts?: Partial<Record<ModelKind, number>>;
  previewEntries: GroupEntry[];
  createdAt: string;
}

export interface GroupEntry {
  id: string;
  groupId: string;
  catalogEntityId: string | null;
  providerModelKey: string | null;
  modelId: string;
  modelName: string;
  displayName?: string;
  /** The model's main job; absent from an older server, which means chat. */
  kind?: ModelKind;
  /** The lists of the group the entry is in. */
  kinds?: ModelKind[];
  /** Everything its model does. */
  modelKinds?: ModelKind[];
  /** Text to speech: the voice for requests that name none the model has, and the voices the provider lists. */
  voice?: string | null;
  voices?: string[];
  /** Embeddings: the apps that built a search on this model. */
  searchApps?: { instanceId: string; name: string; lastUsedAt: string }[];
  modelSlug: string | null;
  modelIconKey: string | null;
  creator: string | null;
  providerId: string;
  providerAccountId: string | null;
  providerAccountNickname: string | null;
  providerName: string;
  providerIconKey: string | null;
  rawModelId: string;
  alias: string | null;
  enabled: boolean;
  position: number;
  hiddenAliases: string[];
  providerAvailable: boolean;
  needsReview: boolean;
  inputPrice: string | null;
  outputPrice: string | null;
  contextWindow: number | null;
  maxOutput: number | null;
}

export interface GroupDetail extends Omit<GroupSummary, "entryCount" | "enabledEntryCount" | "kindCounts" | "previewEntries"> {
  entries: GroupEntry[];
  /** The apps and tools that ask this group. */
  usedBy?: { instanceId: string; name: string }[];
}
