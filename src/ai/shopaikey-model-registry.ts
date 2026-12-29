import { createHash } from 'node:crypto';
import { z } from 'zod';

// ShopAIKey public maximum listed rates, 2026-11-24, in USD credit per million tokens.
// These numbers also express microcredits per token in the application ledger.
export const shopAiKeyProfiles = {
  fast: { model: 'gpt-4.1-nano', capability: 'text', input: 0.30, output: 1.20, timeoutMs: 15000, outputTokens: 6000 },
  interactive: { model: 'gpt-4.1-mini', capability: 'text', input: 1.20, output: 4.80, timeoutMs: 45000, outputTokens: 8000 },
  analysis: { model: 'gpt-5-mini', capability: 'reasoning', input: 0.75, output: 6, timeoutMs: 60000, outputTokens: 12000 },
  document: { model: 'gemini-3-flash-preview', capability: 'pdf', input: 3.204, output: 19.224, timeoutMs: 45000, outputTokens: 4096 },
} as const;

const profileName = z.enum(['fast', 'interactive', 'analysis', 'document']);
type ProfileName = z.infer<typeof profileName>;
const alternativeAnalysis = { model: 'gpt-5.4-mini', capability: 'reasoning', input: 2.25, output: 13.50, timeoutMs: 60000, outputTokens: 12000 } as const;
export type ShopAiKeyProfile = (typeof shopAiKeyProfiles)[ProfileName] | typeof alternativeAnalysis;
type Profiles = Record<ProfileName, ShopAiKeyProfile>;

/** Explicit compatibility selection. The conservative gateway reservation uses the 3x price group. */
export function resolveShopAiKeyProfiles(analysisModel?: string): Profiles {
  if (!analysisModel || analysisModel === shopAiKeyProfiles.analysis.model) return shopAiKeyProfiles;
  if (analysisModel === alternativeAnalysis.model) return { ...shopAiKeyProfiles, analysis: alternativeAnalysis };
  throw new Error('Unsupported SHOPAIKEY_ANALYSIS_MODEL.');
}
type ModelRoute = { primary: ProfileName; fallback: ProfileName | null };

const standard = {
  'cv-quality-screening': { primary: 'document', fallback: null },
  'cv-analyst': { primary: 'fast', fallback: 'interactive' },
  'role-matcher': { primary: 'fast', fallback: 'interactive' },
  'interview-coordinator': { primary: 'fast', fallback: 'interactive' },
  'interview-conversation': { primary: 'analysis', fallback: null },
  'interview-evaluator': { primary: 'analysis', fallback: null },
  'project-planner': { primary: 'analysis', fallback: null },
  'code-reviewer': { primary: 'analysis', fallback: null },
  'learning-mentor': { primary: 'interactive', fallback: null },
  'performance-advisor': { primary: 'interactive', fallback: null },
  'replacement-advisor': { primary: 'fast', fallback: 'interactive' },
  'instructor-assistant': { primary: 'analysis', fallback: null },
  'knowledge-assistant': { primary: 'interactive', fallback: null },
  'report-suggestions': { primary: 'interactive', fallback: null },
} as const satisfies Record<string, ModelRoute>;

export type ShopAiKeyRouteId = keyof typeof standard;
const rule = z.object({ primary: profileName, fallback: profileName.nullable() }).strict();
export const isShopAiKeyRoute = (route: string): route is ShopAiKeyRouteId => Object.hasOwn(standard, route);

export function shopAiKeyRoutes(overrides?: string): Record<ShopAiKeyRouteId, ModelRoute> {
  const routes: Record<ShopAiKeyRouteId, ModelRoute> = { ...standard };
  if (!overrides) return routes;
  try {
    const changes = z.record(z.string(), rule).parse(JSON.parse(overrides) as unknown);
    for (const [id, selection] of Object.entries(changes)) {
      if (!isShopAiKeyRoute(id) || selection.primary === selection.fallback) throw new Error();
      const required = shopAiKeyProfiles[standard[id].primary].capability;
      const compatible = (name: ProfileName) => shopAiKeyProfiles[name].capability === required;
      if (!compatible(selection.primary) || (selection.fallback && !compatible(selection.fallback))) throw new Error();
      // Interactive routes require at least the interactive profile even though both adapters handle text.
      if (standard[id].primary === 'interactive' && [selection.primary, selection.fallback].includes('fast')) throw new Error();
      routes[id] = selection;
    }
    return routes;
  } catch {
    throw new Error('Invalid SHOPAIKEY_ROUTE_OVERRIDES. Check route, capabilities and distinct primary/fallback.');
  }
}

export function shopAiKeyPolicyVersion(id: ShopAiKeyRouteId, route: ModelRoute, outputCap?: number, profiles: Profiles = shopAiKeyProfiles): string {
  const config = [id, profiles[route.primary], route.fallback && profiles[route.fallback], outputCap];
  return 'shopv1-' + createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 24);
}
