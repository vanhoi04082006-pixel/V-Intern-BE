import { buildTestInterviewPayload, buildTestSprintPlan } from "./project-first-provider.mjs";

const fixtureKey = "vintern-staging-transport-fixture";
const geminiHost = "generativelanguage.googleapis.com";
if (process.env.DB_NAME !== "VIntern_LocalStaging" ||
    process.env.DB_HOST !== "sql" || process.env.AI_API_KEY !== fixtureKey) {
  throw Error("AI transport fixture requires the isolated staging stack");
}

const fetchOriginal = globalThis.fetch.bind(globalThis);
const statuses = new Set([429, 500, 502, 503, 504]);
const categories = ["content", "layout", "presentation", "readability"];
const completion = (payload) => Response.json({
  candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(payload) }] } }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30 },
});

globalThis.fetch = async (target, init) => {
  const url = new URL(target instanceof Request ? target.url : target);
  if (url.hostname !== geminiHost) return fetchOriginal(target, init);
  if (url.protocol !== "https:" || init?.method !== "POST" ||
      new Headers(init.headers).get("x-goog-api-key") !== fixtureKey) {
    throw Error("AI transport fixture refused unexpected request");
  }

  const body = JSON.parse(init.body);
  const input = JSON.parse(body.contents[0].parts[0].text);
  const properties = body.generationConfig?.responseJsonSchema?.properties ?? {};
  const prompt = body.systemInstruction?.parts?.[0]?.text ?? "";

  if (input.policy && input.segments) {
    const scenario = input.policy.examples;
    const status = Number(/^QA_FAIL_(\d{3})$/.exec(scenario)?.[1]);
    if (statuses.has(status)) return Response.json({}, { status });
    if (scenario === "QA_FAIL_TIMEOUT") return new Promise((_, reject) => {
      if (init.signal.aborted) reject(init.signal.reason);
      else init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
    if (scenario === "QA_FAIL_NETWORK") throw new TypeError("Staging simulated connection failure");
    if (scenario === "QA_FAIL_JSON") return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: "{" }] } }],
    });
    if (scenario === "QA_FAIL_PARTIAL") return completion({ content: {} });
    const level = scenario === "QA_CV_REJECT" ? 1 : scenario === "QA_FAIL_SCORE" ? 9 : 4;
    return completion(Object.fromEntries(categories.map((key) => [key, {
      level, reason: "Kết quả dữ liệu tổng hợp của Local Staging.", ref: null, quote: null, page: 1,
    }])));
  }

  if (Array.isArray(input.observations)) return completion(input.observations.length
    ? { action: "final", query: "" }
    : { action: "tool", query: "React TypeScript CV" });
  if (Array.isArray(input.segments)) {
    const segment = input.segments.find((item) => /React.{4,35}/.test(item.text));
    const quote = segment?.text.match(/React.{4,35}/)?.[0];
    return completion({
      confidence: quote ? 0.94 : 0.1,
      missing: [],
      facts: quote ? [{ skill: "React", ref: segment.ref, quote }] : [],
    });
  }
  if (Array.isArray(input.roles) && input.facts) {
    const role = input.roles.find((item) => item.code === "frontend");
    return completion({
      roleCode: role?.code ?? null, factIndexes: role ? [0] : [],
      confidence: role ? 0.95 : 0.1, reason: "Đối chiếu bằng chứng React tổng hợp.",
    });
  }
  if (Array.isArray(input.slots)) return completion({
    slotId: input.slots[0]?.id ?? null, reason: "Khung giờ mở đầu tiên.",
  });
  if (input.plannedQuestion) return completion(buildTestInterviewPayload({ task: "interview_next_question", input }));
  if ("needsFollowUp" in properties) return completion(buildTestInterviewPayload({ task: "interview_follow_up", input }));
  if (Array.isArray(input.careerCatalog) && Array.isArray(input.answers)) {
    return completion(buildTestInterviewPayload({ task: "recruitment-evaluation", input }));
  }
  if (input.question && /ví dụ|clarif|gợi ý/i.test(prompt)) return completion(buildTestInterviewPayload({ task: "clarify_interview_question", input }));
  if ("sprints" in properties) return completion(buildTestSprintPlan(input));
  return Response.json({}, { status: 400 });
};
