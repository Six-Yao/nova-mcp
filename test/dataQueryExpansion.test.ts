import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  type NjuSessionAccess,
} from "../src/core/api.js";
import {
  AcademicAdapter,
  DataRegistry,
  WorkstudyAdapter,
} from "../src/data/api.js";
import { installation } from "./helpers.js";

type FetchHandler = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

function sessions(handler: FetchHandler): NjuSessionAccess {
  return {
    hasActive: async () => true,
    withSession: async (_userId, _origins, run) => run({ fetch: handler }),
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function pathOf(input: string | URL): string {
  return new URL(input.toString()).pathname;
}

function formOf(init: RequestInit | undefined): URLSearchParams {
  return new URLSearchParams(String(init?.body ?? ""));
}

function academicAdapter(handler: FetchHandler): AcademicAdapter {
  return new AcademicAdapter({
    baseUrl: new URL("https://ehall.example"),
    roleId: "10000000000000001",
    warningRoleId: "10000000000000002",
    programRoleId: "10000000000000003",
    sessions: sessions(handler),
  });
}

const readContext = (resource: string, params: Record<string, string> = {}) => ({
  userId: installation.userId,
  resource,
  params,
});

test("grades paginate and normalize ehall rows", async () => {
  const requests: Array<{ path: string; init?: RequestInit }> = [];
  const adapter = academicAdapter(async (input, init) => {
    const path = pathOf(input);
    requests.push({ path, init });
    if (path.endsWith("/index.do")) return new Response("<html></html>");
    if (path.includes("/changeAppRole/cjcx/10000000000000001.do")) {
      return new Response("{}");
    }
    if (path.endsWith("/cxxscjd.do")) {
      const page = formOf(init).get("pageNumber");
      return json({
        code: "0",
        datas: {
          cxxscjd: {
            totalSize: 3,
            rows:
              page === "1"
                ? [
                    {
                      XNXQDM: "2025-2026-2",
                      KCH: "00000001",
                      KCM: "示例课程一",
                      XF: "3",
                      KCXZDM_DISPLAY: "通修",
                      ZCJ: "90",
                      SFJG: "1",
                    },
                    {
                      XNXQDM: "2025-2026-1",
                      KCH: "00000002",
                      KCM: "示例课程二",
                      XF: 2.5,
                      KCXZDM_DISPLAY: "核心",
                      ZCJ: "通过",
                      SFJG: "0",
                    },
                  ]
                : [
                    {
                      XNXQDM: "2025-2026-1",
                      KCH: "00000003",
                      KCM: "示例课程三",
                      XF: "1",
                      KCXZDM_DISPLAY: "选修",
                      ZCJ: "85",
                    },
                  ],
          },
        },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  });

  assert.deepEqual(await adapter.read(readContext("grades")), {
    grades: [
      {
        term: "2025-2026-2",
        courseId: "00000001",
        courseName: "示例课程一",
        credits: 3,
        category: "通修",
        score: "90",
        passed: true,
      },
      {
        term: "2025-2026-1",
        courseId: "00000002",
        courseName: "示例课程二",
        credits: 2.5,
        category: "核心",
        score: "通过",
        passed: false,
      },
      {
        term: "2025-2026-1",
        courseId: "00000003",
        courseName: "示例课程三",
        credits: 1,
        category: "选修",
        score: "85",
        passed: null,
      },
    ],
  });
  assert.equal(
    requests.filter((request) => request.path.endsWith("/cxxscjd.do")).length,
    2,
  );
  assert.ok(
    requests.some((request) =>
      request.path.includes("/changeAppRole/cjcx/10000000000000001.do"),
    ),
  );
});

test("warnings normalize terms, review and progress", async () => {
  const roleBodies: URLSearchParams[] = [];
  const adapter = academicAdapter(async (input, init) => {
    const path = pathOf(input);
    if (path.endsWith("/index.do")) return new Response("<html></html>");
    if (path.endsWith("/setJwCommonAppRole.do")) {
      const body = formOf(init);
      roleBodies.push(body);
      return json({ code: "0" });
    }
    if (path.endsWith("/cxxsyjpcjg.do")) {
      return json({
        code: "0",
        datas: {
          cxxsyjpcjg: {
            totalSize: 1,
            rows: [
              {
                XNXQDM: "2025-2026-2",
                YJJB: "1",
                SCJLDM_DISPLAY: "正常",
                YJYY: "继续保持",
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/cxxyyjjsjg.do")) {
      return json({
        code: "0",
        datas: {
          cxxyyjjsjg: {
            totalSize: 1,
            rows: [
              {
                PYFAMC: "示例培养方案",
                SCJLDM: "正常",
                YJYY: "审核通过",
                YHZXF: "59",
                YXBXZXF: "120",
                YHFABXKCXF: "49",
                WXFABXKCXF: "71",
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/cxlbxssj.do")) {
      return json({
        code: "0",
        datas: {
          cxlbxssj: {
            totalSize: 1,
            rows: [
              {
                XNXQDM: "2025-2026-1",
                KCH: "00000001",
                KCM: "示例课程",
                KCXZDM_DISPLAY: "通修",
                XF: "3",
                ZCJ: "90",
                YXBZ: "示例备注",
              },
            ],
          },
        },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  });

  assert.deepEqual(await adapter.read(readContext("warnings")), {
    terms: [
      {
        term: "2025-2026-2",
        level: "1",
        result: "正常",
        message: "继续保持",
      },
    ],
    review: {
      programName: "示例培养方案",
      conclusion: "正常",
      message: "审核通过",
      completedCredits: 59,
      requiredCredits: 120,
      completedRequiredCredits: 49,
      missingRequiredCredits: 71,
    },
    progress: [
      {
        term: "2025-2026-1",
        courseId: "00000001",
        courseName: "示例课程",
        category: "通修",
        credits: 3,
        score: "90",
        note: "示例备注",
      },
    ],
  });
  assert.equal(roleBodies.length, 1);
  assert.equal(roleBodies[0]?.get("appName"), "xyyj");
  assert.equal(roleBodies[0]?.get("roleId"), "10000000000000002");
});

test("program detail accepts an explicit program id", async () => {
  const requested: string[] = [];
  const adapter = academicAdapter(async (input, init) => {
    const path = pathOf(input);
    requested.push(path);
    if (path.endsWith("/index.do")) return new Response("<html></html>");
    if (path.endsWith("/setJwCommonAppRole.do")) {
      assert.equal(formOf(init).get("appName"), "qxfacx");
      return json({ code: "0" });
    }
    if (path.endsWith("/qxpyfacx.do")) {
      assert.equal(formOf(init).get("PYFADM"), "plan-1");
      return json({
        code: "0",
        datas: {
          qxpyfacx: {
            totalSize: 1,
            rows: [
              {
                PYFADM: "plan-1",
                PYFAMC: "2025级软件工程主修培养方案",
                NJDM: "2025",
                DWDM_DISPLAY: "示例学院",
                ZYDM_DISPLAY: "软件工程",
                XDLXDM_DISPLAY: "主修",
                ZGKC: "160",
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/kzcx.do")) {
      assert.equal(formOf(init).get("PYFADM"), "plan-1");
      return json({
        code: "0",
        datas: {
          kzcx: {
            totalSize: 1,
            rows: [
              {
                KZH: "node-1",
                FKZH: "",
                KZM: "专业核心课程",
                KZLXDM_DISPLAY: "课程组",
                KCZXF: "12",
                XDYQC: "节点说明",
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/kzkccxnddz.do")) {
      assert.equal(formOf(init).get("KZH"), "node-1");
      return json({
        code: "0",
        datas: {
          kzkccxnddz: {
            totalSize: 1,
            rows: [
              {
                KCH: "00000001",
                KCM: "示例课程",
                XF: "3",
                KCLBDM_DISPLAY: "核心",
                XNXQ: "1-1",
                BZ: "示例备注",
              },
            ],
          },
        },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  });

  assert.deepEqual(
    await adapter.read(readContext("program", { programId: "plan-1" })),
    {
      program: {
        id: "plan-1",
        name: "2025级软件工程主修培养方案",
        year: "2025",
        college: "示例学院",
        major: "软件工程",
        track: "主修",
        minCredits: 160,
      },
      nodes: [
        {
          id: "node-1",
          parentId: "",
          name: "专业核心课程",
          type: "课程组",
          credits: 12,
          description: "节点说明",
        },
      ],
      courses: [
        {
          nodeId: "node-1",
          courseId: "00000001",
          name: "示例课程",
          credits: 3,
          category: "核心",
          semester: "1-1",
          note: "示例备注",
        },
      ],
    },
  );
  assert.equal(
    requested.some((path) => path.endsWith("/cxxsjbxx.do")),
    false,
  );
});

test("program without a parameter resolves a unique current plan", async () => {
  const requested: string[] = [];
  const adapter = academicAdapter(async (input, init) => {
    const path = pathOf(input);
    requested.push(path);
    if (path.endsWith("/index.do")) return new Response("<html></html>");
    if (path.endsWith("/setJwCommonAppRole.do")) {
      return json({ code: "0" });
    }
    if (path.endsWith("/cxxsjbxx.do")) {
      return json({
        code: "0",
        datas: {
          cxxsjbxx: {
            totalSize: 1,
            rows: [{ XZNJ: "2025", ZYMC: "软件工程" }],
          },
        },
      });
    }
    if (path.endsWith("/qxpyfacxzl.do")) {
      const query = String(formOf(init).get("querySetting"));
      assert.match(query, /"name":"NJDM","value":"2025"/);
      assert.match(query, /"name":"PYFAMC","value":"软件工程"/);
      return json({
        code: "0",
        datas: {
          qxpyfacxzl: {
            totalSize: 2,
            rows: [
              {
                PYFADM: "plan-minor",
                PYFAMC: "2025级软件工程辅修培养方案",
                NJDM: "2025",
                XDLXDM_DISPLAY: "辅修",
              },
              {
                PYFADM: "plan-main",
                PYFAMC: "2025级软件工程主修培养方案",
                NJDM: "2025",
                XDLXDM_DISPLAY: "主修",
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/qxpyfacx.do")) {
      assert.equal(formOf(init).get("PYFADM"), "plan-main");
      return json({
        code: "0",
        datas: {
          qxpyfacx: {
            totalSize: 1,
            rows: [
              {
                PYFADM: "plan-main",
                PYFAMC: "2025级软件工程主修培养方案",
                NJDM: "2025",
                XDLXDM_DISPLAY: "主修",
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/kzcx.do")) {
      return json({
        code: "0",
        datas: { kzcx: { totalSize: 0, rows: [] } },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  });

  const result = (await adapter.read(readContext("program"))) as {
    program: { id: string };
    nodes: unknown[];
    courses: unknown[];
  };
  assert.equal(result.program.id, "plan-main");
  assert.deepEqual(result.nodes, []);
  assert.deepEqual(result.courses, []);
  assert.ok(requested.some((path) => path.endsWith("/cxxsjbxx.do")));
});

test("program without a parameter refuses an ambiguous match", async () => {
  const adapter = academicAdapter(async (input) => {
    const path = pathOf(input);
    if (path.endsWith("/index.do")) return new Response("<html></html>");
    if (path.endsWith("/setJwCommonAppRole.do")) {
      return json({ code: "0" });
    }
    if (path.endsWith("/cxxsjbxx.do")) {
      return json({
        code: "0",
        datas: {
          cxxsjbxx: {
            totalSize: 1,
            rows: [{ XZNJ: "2025", ZYMC: "软件工程" }],
          },
        },
      });
    }
    if (path.endsWith("/qxpyfacxzl.do")) {
      return json({
        code: "0",
        datas: {
          qxpyfacxzl: {
            totalSize: 2,
            rows: [
              {
                PYFADM: "plan-a",
                PYFAMC: "2025级软件工程主修培养方案",
                NJDM: "2025",
                XDLXDM_DISPLAY: "主修",
              },
              {
                PYFADM: "plan-b",
                PYFAMC: "2025级软件工程实验班主修培养方案",
                NJDM: "2025",
                XDLXDM_DISPLAY: "主修",
              },
            ],
          },
        },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  });

  await assert.rejects(
    () => adapter.read(readContext("program")),
    (error: unknown) =>
      error instanceof AppError && error.code === "UPSTREAM_UNAVAILABLE",
  );
});

test("empty grades and warnings return stable empty shapes", async () => {
  const grades = academicAdapter(async (input) => {
    const path = pathOf(input);
    if (path.endsWith("/index.do")) return new Response("<html></html>");
    if (path.includes("/changeAppRole/cjcx/")) return new Response("{}");
    if (path.endsWith("/cxxscjd.do")) {
      return json({
        code: "0",
        datas: { cxxscjd: { totalSize: 0, rows: [] } },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  });
  assert.deepEqual(await grades.read(readContext("grades")), { grades: [] });

  const warnings = academicAdapter(async (input) => {
    const path = pathOf(input);
    if (path.endsWith("/index.do")) return new Response("<html></html>");
    if (path.endsWith("/setJwCommonAppRole.do")) return json({ code: "0" });
    for (const endpoint of ["cxxsyjpcjg", "cxxyyjjsjg", "cxlbxssj"]) {
      if (path.endsWith(`/${endpoint}.do`)) {
        return json({
          code: "0",
          datas: { [endpoint]: { totalSize: 0, rows: [] } },
        });
      }
    }
    throw new Error(`unexpected request: ${path}`);
  });
  assert.deepEqual(await warnings.read(readContext("warnings")), {
    terms: [],
    review: {
      programName: "",
      conclusion: "",
      message: "",
      completedCredits: 0,
      requiredCredits: 0,
      completedRequiredCredits: 0,
      missingRequiredCredits: 0,
    },
    progress: [],
  });
});

test("workstudy uses the session user and normalizes all resources", async () => {
  const requests: Array<{ path: string; body: URLSearchParams }> = [];
  const adapter = new WorkstudyAdapter({
    baseUrl: new URL("https://ehall.example"),
    sessions: sessions(async (input, init) => {
      const path = pathOf(input);
      requests.push({ path, body: formOf(init) });
      if (path.endsWith("/index.do")) {
        return new Response(
          '<script>var pageMeta = {"params":{"userId":"20250001"}};</script>',
        );
      }
      if (path.endsWith("/queryCanApplyJobs.do")) {
        return json({
          code: "0",
          datas: {
            queryCanApplyJobs: {
              totalSize: 1,
              rows: [
                {
                  GWDM: "job-1",
                  GWMC: "示例岗位",
                  DWMC: "示例单位",
                  GWLXMC: "长期岗位",
                  BCBZ: "20/小时",
                  GZDD: "示例楼 101",
                  GZKSRQ: "2026-09-01",
                  GZJSRQ: "2027-06-30",
                  SQRS: "3",
                  YGRS: "1",
                  XQRS: "2",
                  SFYZM: "0",
                },
              ],
            },
          },
        });
      }
      if (path.endsWith("/queryStudentApplyRecord.do")) {
        return json({
          code: "0",
          datas: {
            queryStudentApplyRecord: {
              totalSize: 2,
              rows: [
                {
                  SQBH: "apply-1",
                  SQRQ: "2026-09-01 10:00:00",
                  SQLY: "",
                  SFTJ_DISPLAY: "不服从调剂",
                  GWDM: "job-1",
                  GWMC: "示例岗位一",
                  DWMC: "示例单位一",
                  SHZT_DISPLAY: "审核通过",
                },
                {
                  SQBH: "apply-1",
                  SQRQ: "2026-09-01 10:00:00",
                  SQLY: "",
                  SFTJ_DISPLAY: "不服从调剂",
                  GWDM: "job-2",
                  GWMC: "示例岗位二",
                  DWMC: "示例单位二",
                  SHZT_DISPLAY: "审核中",
                },
              ],
            },
          },
        });
      }
      if (path.endsWith("/queryStudentJobs.do")) {
        return json({
          code: "0",
          datas: {
            queryStudentJobs: {
              totalSize: 1,
              rows: [
                {
                  SGBH: "placement-1",
                  SQBH: "apply-1",
                  GWDM: "job-1",
                  GWMC: "示例岗位",
                  DWMC: "示例单位",
                  ZGZTMC: "在岗",
                  GZKSRQ: "2026-09-01",
                  GZJSRQ: "",
                  YHXCE: "999",
                },
              ],
            },
          },
        });
      }
      if (path.endsWith("/queryStudentJobSalary.do")) {
        return json({
          code: "0",
          datas: {
            queryStudentJobSalary: {
              totalSize: 1,
              rows: [
                {
                  FQYF: "2026-10",
                  BCBZ: "25",
                  GS: "20",
                  JSJE: "500",
                  SFJE: "500",
                },
              ],
            },
          },
        });
      }
      throw new Error(`unexpected request: ${path}`);
    }),
  });

  assert.deepEqual(await adapter.read(readContext("opportunities")), {
    jobs: [
      {
        id: "job-1",
        title: "示例岗位",
        unit: "示例单位",
        type: "长期岗位",
        salary: "20/小时",
        location: "示例楼 101",
        workTime: "2026-09-01 - 2027-06-30",
        applicants: 3,
        accepted: 1,
        demand: 2,
        full: false,
        available: true,
      },
    ],
  });
  assert.deepEqual(await adapter.read(readContext("applications")), {
    applications: [
      {
        id: "apply-1",
        appliedAt: "2026-09-01 10:00:00",
        reason: "",
        adjustment: "不服从调剂",
        jobs: [
          {
            id: "job-1",
            title: "示例岗位一",
            unit: "示例单位一",
            status: "审核通过",
          },
          {
            id: "job-2",
            title: "示例岗位二",
            unit: "示例单位二",
            status: "审核中",
          },
        ],
      },
    ],
  });
  assert.deepEqual(await adapter.read(readContext("placements")), {
    placements: [
      {
        id: "placement-1",
        title: "示例岗位",
        unit: "示例单位",
        status: "在岗",
        startDate: "2026-09-01",
        endDate: "",
        totalPaid: 500,
        payments: [
          {
            period: "2026-10",
            amount: 500,
            hours: 20,
            rate: 25,
          },
        ],
      },
    ],
  });

  const dataQueries = requests.filter(
    (request) => !request.path.endsWith("/index.do"),
  );
  assert.ok(dataQueries.every((request) => request.body.get("XSBH") === "20250001"));
  const salaryRequest = requests.find((request) =>
    request.path.endsWith("/queryStudentJobSalary.do"),
  );
  assert.equal(salaryRequest?.body.get("SQBH"), "apply-1");
  assert.equal(salaryRequest?.body.get("SGBH"), "placement-1");
  assert.equal(salaryRequest?.body.get("GWDM"), "job-1");
});

test("empty workstudy resources return empty arrays", async () => {
  const adapter = new WorkstudyAdapter({
    baseUrl: new URL("https://ehall.example"),
    sessions: sessions(async (input) => {
      const path = pathOf(input);
      if (path.endsWith("/index.do")) {
        return new Response(
          '<script>var pageMeta = {"params":{"userId":"20250001"}};</script>',
        );
      }
      for (const endpoint of [
        "queryCanApplyJobs",
        "queryStudentApplyRecord",
        "queryStudentJobs",
      ]) {
        if (path.endsWith(`/${endpoint}.do`)) {
          return json({
            code: "0",
            datas: { [endpoint]: { totalSize: 0, rows: [] } },
          });
        }
      }
      throw new Error(`unexpected request: ${path}`);
    }),
  });
  assert.deepEqual(await adapter.read(readContext("opportunities")), { jobs: [] });
  assert.deepEqual(await adapter.read(readContext("applications")), {
    applications: [],
  });
  assert.deepEqual(await adapter.read(readContext("placements")), {
    placements: [],
  });
});

test("data registry discovers academic and workstudy resources by scope", () => {
  const registry = new DataRegistry([
    academicAdapter(async () => new Response("{}")),
    new WorkstudyAdapter({
      baseUrl: new URL("https://ehall.example"),
      sessions: sessions(async () => new Response("{}")),
    }),
  ]);
  assert.deepEqual(registry.scopes(), [
    "nju-academic:read",
    "nju-workstudy:read",
  ]);
  assert.deepEqual(
    registry
      .list(["nju-workstudy:read"])
      .map((resource) => `${resource.namespace}/${resource.resource}`),
    [
      "workstudy/applications",
      "workstudy/opportunities",
      "workstudy/placements",
    ],
  );
});
