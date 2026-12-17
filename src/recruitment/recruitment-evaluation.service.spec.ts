import { DataSource } from "typeorm";
import { AiService } from "../ai/ai.service";
import { RecruitmentEvaluationService } from "./recruitment-evaluation.service";
import { RecruitmentService } from "./recruitment.service";
import { CareerRolesService } from '../career-roles/career-roles.service';

describe("chat evaluation evidence", () => {
  function harness(delivered = true, cvFacts?: Array<{ skill: string; ref: string; quote: string }>, openRoles: string[] = []) {
    const session = {
      id: "s",
      userId: "u",
      status: "submitted",
      questionCount: 10,
      roleCode: "frontend",
    };
    const questions = Array.from({ length: 10 }, (_, n) => ({
      id: `q${n}`,
      position: n + 1,
      category: n < 2 || n > 7 ? "soft" : "technical",
      promptSnapshot: `Bank ${n}`,
      rubricSnapshot: JSON.stringify({
        expected: `Reference ${n}`,
        keywords: ["concrete"],
        scoringGuide: "Evidence",
        phase: "technical",
      }),
    }));
    const turns = delivered
      ? questions.map((q) => ({
          questionId: q.id.toUpperCase(),
          prompt: `Delivered ${q.position}`,
          clarificationPrompt: q.position === 1 ? "Clarified question" : null,
        }))
      : [];
    const builder = {
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn(async () => session),
    };
    const repo = (target: { name: string }) => ({
      createQueryBuilder: () => builder,
      find: async () =>
        target.name === "InterviewSessionQuestion"
          ? questions
          : questions.map((q) => ({
              sessionQuestionId: q.id,
              answerText: `Answer ${q.position}`,
            })),
    });
    const db = {
      transaction: async (work: (em: unknown) => Promise<unknown>) =>
        work({ getRepository: repo, save: async () => session,
          query: async (sql: string) => sql.includes('SELECT id,status FROM interview_evaluation_attempts')
            ? [{ id: 'synthetic-attempt', status: 'running' }]
            : sql.includes('SELECT s.id FROM interview_sessions') ? [{ id: session.id }] : [],
        }),
      getRepository: repo,
      query: jest.fn(async (sql: string) => {
        if (sql.includes("interview_conversation_turns")) return turns;
        if (sql.includes("interview_admissions") && cvFacts) return [{ cvFactsJson: JSON.stringify({ facts: cvFacts }), roundId: 'round' }];
        if (sql.includes("interview_slots")) return openRoles.map(roleCode => ({ roleCode }));
        return [];
      }),
    };
    const ai = {
      generateStructuredWithRun: jest.fn(async () => ({
        data: {
          technicalScore: 80,
          softSkillScore: 80,
          criteria: [],
          strengths: [],
          weaknesses: [],
          feedback: "Synthetic evaluation",
        },
        run: { id: "run" },
        result: { model: "test" },
      })),
    };
    const service = new RecruitmentEvaluationService(
      ai as unknown as AiService,
      {} as RecruitmentService,
      db as unknown as DataSource,
      { listRecruiting: async () => ({ items: [{ code: 'data_analyst', label: 'Data Analyst', requiredSkills: ['SQL'], version: 7 }] }), label: async () => 'Frontend Developer' } as unknown as CareerRolesService,
    );
    Object.defineProperty(service, "persistEvaluation", {
      value: jest.fn(async () => {
        throw new Error("STOP_AFTER_AI");
      }),
    });
    return { service, ai, session };
  }
  it("grades delivered wording/clarification against internal bank references, not a different planned prompt", async () => {
    const h = harness();
    await expect(h.service.evaluateSession("s", {})).rejects.toThrow(
      "STOP_AFTER_AI",
    );
    const call = h.ai.generateStructuredWithRun.mock.calls[0] as unknown as [
      {
        request: { input: { questions: Array<Record<string, unknown>>; careerCatalog: Array<Record<string, unknown>> } };
        promptVersion: string;
      },
    ];
    expect(call[0].promptVersion).toBe("recruitment-evaluation-v6");
    expect(call[0].request.input.careerCatalog).toEqual([{ code: 'data_analyst', label: 'Data Analyst', requiredSkills: ['SQL'], version: 7 }]);
    expect(call[0].request.input.questions).toHaveLength(10);
    expect(call[0].request.input.questions[0]).toMatchObject({
      prompt: "Delivered 1",
      clarification: "Clarified question",
      rubric: { expected: "Reference 0" },
    });
    expect(
      call[0].request.input.questions.some((q) =>
        String(q.prompt).startsWith("Bank"),
      ),
    ).toBe(false);
  });
  it("forwards the admitted CV with interview answers and excludes alternatives closed in the round", async () => {
    const cvFacts = [{ skill: 'SQL', ref: 'page:1', quote: 'Wrote advanced SQL queries' }];
    for (const openRoles of [['data_analyst'], []]) {
      const h = harness(true, cvFacts, openRoles);
      await expect(h.service.evaluateSession("s", {})).rejects.toThrow("STOP_AFTER_AI");
      expect(h.ai.generateStructuredWithRun).toHaveBeenCalledWith(expect.objectContaining({
        request: expect.objectContaining({
          input: expect.objectContaining({
            cvFacts,
            answers: expect.arrayContaining([expect.objectContaining({ position: 1, answerText: 'Answer 1' })]),
            careerCatalog: openRoles.length ? [expect.objectContaining({ code: 'data_analyst' })] : [],
          }),
        }),
      }));
    }
  });
  it("rejects missing delivered chat evidence and leaves the session retryable without calling AI", async () => {
    const h = harness(false);
    await expect(h.service.evaluateSession("s", {})).rejects.toMatchObject({
      response: { code: "AI_INVALID_RESPONSE" },
    });
    expect(h.ai.generateStructuredWithRun).not.toHaveBeenCalled();
    expect(h.session.status).toBe("evaluation_failed");
  });
});
