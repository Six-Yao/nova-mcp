---
date: 2026-12-07
status: current
code:
  - src/data/adapters/academic.ts
  - src/data/adapters/workstudy.ts
  - src/data/api.ts
  - src/data/registry.ts
  - src/core/config.ts
  - src/index.ts
  - test/dataQueryExpansion.test.ts
---

# Data Query Expansion

## 是什么

本文件定义四个 ehall 应用的数据查询资源：成绩、学业预警、培养方案和勤工助学。
资源仍由 `data` 模块的适配器注册，不新增 HTTP 路由或 MCP 工具。

提供稳定、只读、按当前登录用户取数的 DTO，并为成绩、预警和培养方案复用既有的
`nju-academic:read` 域 scope；勤工助学属于独立学生事务域，使用新 scope
`nju-workstudy:read`。

非目标：

- 不提供申请、撤销、退课、提交等写操作。
- 不把 ehall 的原始 JSON、原始字段全集、Cookie、CASTGC 或错误正文透给下游。
- 不改变成绩、预警、培养方案和勤工助学的上游业务规则。
- 不引入通用 URL 代理，也不允许调用方传入学号、用户 ID 或任意上游路径。
- 不把勤工助学归入 `nju-academic:read`，避免扩大已有 MCP 的授权范围。

## 契约

### 资源矩阵

| resource | scope | params | schema |
| --- | --- | --- | --- |
| `academic/grades` | `nju-academic:read` | 无 | `nju.academic.grades` v1 |
| `academic/warnings` | `nju-academic:read` | 无 | `nju.academic.warnings` v1 |
| `academic/program` | `nju-academic:read` | `programId` 可选 | `nju.academic.program` v1 |
| `academic/programs` | `nju-academic:read` | `year`、`major`、`name` 可选 | `nju.academic.programs` v1 |
| `workstudy/opportunities` | `nju-workstudy:read` | 无 | `nju.workstudy.opportunities` v1 |
| `workstudy/applications` | `nju-workstudy:read` | 无 | `nju.workstudy.applications` v1 |
| `workstudy/placements` | `nju-workstudy:read` | 无 | `nju.workstudy.placements` v1 |

所有资源只从固定 origin 的 ehall 应用读取，调用方不传 URL、host、method 或认证头。

### 成绩

`academic/grades` 从 `cjcx` 读取当前用户的全部课程成绩，分页取完后返回：

```json
{
  "grades": [{
    "term": "2025-2026-2",
    "courseId": "00000000",
    "courseName": "示例课程",
    "credits": 3,
    "category": "通修",
    "score": "90",
    "passed": true
  }]
}
```

缺失字符串返回空串，缺失学分返回 `0`，无法判断是否及格时 `passed` 为 `null`。
不提供绩点、排名或考试信息；这些需要单独的上游契约。

### 学业预警

`academic/warnings` 从 `xyyj` 读取当前用户的学期预警、学期审核结果和课程完成进度。
返回：

```json
{
  "terms": [{
    "term": "2025-2026-2",
    "level": "1",
    "result": "正常",
    "message": "示例说明"
  }],
  "review": {
    "programName": "示例培养方案",
    "conclusion": "正常",
    "message": "",
    "completedCredits": 0,
    "requiredCredits": 0,
    "completedRequiredCredits": 0,
    "missingRequiredCredits": 0
  },
  "progress": [{
    "term": "2025-2026-1",
    "courseId": "00000000",
    "courseName": "示例课程",
    "category": "通修",
    "credits": 3,
    "score": "90",
    "note": ""
  }]
}
```

上游没有某项数据时返回空数组或空对象，不伪造“正常”结论。当前用户身份只来自会话，
接口不接受学号参数。

### 培养方案

`academic/program` 的 `programId` 可选：

- 省略 `programId`：从 `xyyj/cxxsjbxx.do` 只读取当前用户的年级和专业展示名，再到
  `qxfacx` 目录按年级和专业筛选，必须唯一匹配后读取方案详情。
- 传入 `programId`：直接按方案代码读取，不再查询学生信息。

返回方案元数据、节点树和节点下课程：

```json
{
  "program": {
    "id": "示例方案代码",
    "name": "示例培养方案",
    "year": "2025",
    "college": "示例学院",
    "major": "示例专业",
    "track": "主修",
    "minCredits": 0
  },
  "nodes": [{
    "id": "示例节点",
    "parentId": "",
    "name": "示例节点",
    "type": "专业核心课程",
    "credits": 0,
    "description": ""
  }],
  "courses": [{
    "nodeId": "示例节点",
    "courseId": "00000000",
    "name": "示例课程",
    "credits": 3,
    "category": "核心",
    "semester": "1-1",
    "note": ""
  }]
}
```

无参数时如果无法唯一匹配当前方案，返回 `UPSTREAM_UNAVAILABLE`，不能任选第一条。
目录匹配使用 `year` 和 `major`，不依赖专业代码。

`academic/programs` 只返回目录列表：

```json
{
  "programs": [{
    "id": "示例方案代码",
    "name": "示例培养方案",
    "year": "2025",
    "college": "示例学院",
    "major": "示例专业",
    "track": "主修",
    "minCredits": 0
  }]
}
```

`year` 对应年级筛选；`major` 和 `name` 对应方案名称包含匹配。所有参数都是可选字符串；
未知参数、空字符串或非法年份由适配器拒绝。

### 勤工助学

`workstudy/opportunities` 返回当前可申请岗位目录，字段包括岗位、单位、类型、薪资标准、
地点、工作时间、申请人数字段和需求人数。`workstudy/applications` 返回当前用户的申请
批次及批次内岗位状态。`workstudy/placements` 返回当前用户的在岗记录、状态和按月薪酬
明细，不返回申请表单或写操作所需的隐藏字段。

三个资源都不接收学号。适配器先从已认证的应用首页读取当前会话对应的应用用户标识，
只用于固定查询端点定位当前用户，不返回下游。返回中的 ID 只用于展示和后续查询。

### 认证、错误与缓存

- 复用 `NjuSessionAccess` 的固定 origin、CAS 跟随和会话失效语义。
- ehall 返回登录页、非 2xx、不可解析 JSON、业务 `code != 0` 或分页不完整时，
  统一返回 `UPSTREAM_UNAVAILABLE`。
- 所有资源按用户隔离；不缓存原始上游响应，不跨用户共享任何对象。
- 成绩、预警和培养方案属于学术域，复用 `nju-academic:read`；勤工助学使用
  `nju-workstudy:read`，并在 OAuth metadata 中只随已注册资源出现。

## 安全与错误

- 身份只来自 data token、安装和 active 南大会话；绝不从工具参数推断用户。勤工助学
  首页返回的应用用户标识只用于固定查询端点，且必须由当前会话取得。
- 当前培养方案的自动定位只使用 `xyyj/cxxsjbxx.do` 的年级和专业展示名，不能读取或
  下发姓名、学号、身份证件、联系方式或其他学生画像字段。
- 不使用 `jbxxapp` 的整页基本信息作为培养方案依赖；它包含远超本功能所需的个人数据。
- 只读查询不能被自动重试为写请求；不实现申请、撤销、退课或提交端点。
- 下游只能看到稳定 DTO；上游字段名、内部节点代码和错误正文不出现在响应中。
- 不把上游响应写入日志、测试 fixture 或文档示例；所有示例均为合成数据。

## 曾经否决的方案

- **复用 `jbxxapp` 读取整套学生基本信息。** 能拿到专业，但会把身份证件、联系方式
  和家庭成员等无关敏感字段带进培养方案取数路径。
- **让 `academic/program` 接收学号或用户 ID。** 允许越权查询他人方案；身份必须来自
  会话。
- **把勤工助学塞进 `nju-academic:read`。** 会让已有学术域客户端静默获得学生事务数据。
- **直接透传 ehall 原始响应。** 字段不稳定，且容易泄露内部结构和不必要字段。
- **首版同时实现写操作。** 申请、撤销和提交需要独立的审批、幂等和审计契约。
