// 糖果毒药：50 颗糖，先选难度（2 / 3 / 4 颗毒药），再一颗一颗吃。
// - 第一颗一定安全；吃完第一颗，用 tools.random 在剩下 49 颗里随机放好毒药，存进
//   player.state，之后只查表。种子开放时封存、结束后公开，谁都能重放核对。
// - 每 10 颗安全糖奖励翻倍：1–10 颗 ×1，11–20 颗 ×2，21–30 颗 ×4，31–40 颗 ×8，41–50 颗 ×16。
// - 一次最多吃 5 颗（网页上多选后按“吃”）；按顺序结算，中途吃到毒药就停。
// - 吃到毒药：待结算清零、结算 0；随时可以提前领走（settle）。每人只结算一次。
// - 奖励按参数定：按“平均每人预算”算（默认，奖池 ÷ 预算 ≈ 能领到的人数），或者发红包的人自己定每颗多少。
// - 金额都是整数，单位是最小单位（LDC、🐟 是分；三方积分红包见 hongbao.step）。

export const meta = {
  name: "糖果毒药",
  description:
    "50 颗糖里有 2/3/4 颗毒药，选难度吃糖，每 10 颗奖励翻倍，吃到毒药清零",
  // 附带网页放在 GitHub Pages（仓库 page/ 目录，由 .github/workflows/pages.yml 发布）：
  page: "https://laoziaichihebaodan.github.io/Posion/",
  points: true,
  raise: true,
};

export const params = [
  {
    key: "mode",
    label: "奖励怎么定",
    hint: "按平均每人预算自动算，或者自己定每颗奖励",
    type: "choice",
    default: "auto",
    options: [
      {
        value: "auto",
        label: "按奖池自动算",
        hint: "按“平均每人预算”算每颗奖励；奖池 ÷ 预算 ≈ 能领到的人数",
      },
      {
        value: "custom",
        label: "自己定每颗奖励",
        hint: "直接填三个难度每颗的奖励",
      },
    ],
  },
  {
    key: "per",
    label: "平均每人预算",
    hint: "奖池 ÷ 这个数 ≈ 能领到的人数，改奖池人数跟着变",
    type: "money",
    min: 1,
    max: 100000000,
    default: 100,
    when: { param: "mode", is: ["auto"] },
  },
  {
    key: "b2",
    label: "简单（2 毒）每颗奖励",
    hint: "第 1–10 颗每颗这么多，之后每 10 颗翻倍",
    type: "money",
    min: 1,
    max: 100000000,
    default: 8,
    when: { param: "mode", is: ["custom"] },
  },
  {
    key: "b3",
    label: "普通（3 毒）每颗奖励",
    hint: "第 1–10 颗每颗这么多，之后每 10 颗翻倍",
    type: "money",
    min: 1,
    max: 100000000,
    default: 14,
    when: { param: "mode", is: ["custom"] },
  },
  {
    key: "b4",
    label: "困难（4 毒）每颗奖励",
    hint: "第 1–10 颗每颗这么多，之后每 10 颗翻倍",
    type: "money",
    min: 1,
    max: 100000000,
    default: 20,
    when: { param: "mode", is: ["custom"] },
  },
];

export const hongbao = {
  title: "糖果毒药",
  prompt: "选难度 2/3/4 开始；点糖选中，按“吃”开吃；输入“领”提前结束",
  pageAutoOpen: true,
  note: "[打开糖果毒药，选难度开始](#附带网页)\n50 颗糖里有 2 / 3 / 4 颗毒药，难度自选。第一颗一定安全；每 10 颗奖励翻倍（1–10 颗 ×1，11–20 颗 ×2，21–30 颗 ×4，31–40 颗 ×8，41–50 颗 ×16）。一次最多吃 5 颗；吃到毒药，还没领的奖励全部清零；随时可以提前领走。",
  total: { default: 10000 },
};

/** 糖的总数。 */
const CANDIES = 50;
/** 一次最多吃几颗。 */
const MAX_EAT = 5;
/** 一个人最多被判定几次（选难度 + 吃 + 领取；50 颗单吃 + 选难度 + 领取是 52 次）。 */
const MAX_ATTEMPTS = 60;

/** 难度：2 / 3 / 4 颗毒药。 */
const DIFF = { 2: "简单", 3: "普通", 4: "困难" };

/**
 * 每个难度“最优停手”时，每颗基础奖励的期望倍数（2 / 3 / 4 颗毒药）。
 * 按“平均每人预算”算奖励时用它：基础奖励 = 预算 ÷ 期望倍数。
 * 2 毒：在第 25 颗收手，50b × 25.5% = 12.76b；3 毒：第 16 颗，22b × 32.5% = 7.15b；
 * 4 毒：第 14 颗，18b × 27.8% = 5.00b。
 */
const EV = [12.7551, 7.1454, 5.0043];

/** 第 safe 颗安全糖的倍率：1–10 颗 ×1，11–20 颗 ×2，21–30 颗 ×4，31–40 颗 ×8，41–50 颗 ×16。 */
const multOf = (safe) => 2 ** Math.floor((safe - 1) / 10);

/** 整数分 → "20.00"。 */
function formatAmount(minor) {
  const sign = minor < 0 ? "-" : "";
  const value = Math.abs(minor);
  return `${sign}${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`;
}

/** 最小单位 → 文字，和 tools.money.format 一样（三方积分红包按 hongbao.step 定小数位）。 */
function formatUnits(amount, step) {
  const s = step ?? "0.01";
  if (s === "0.01") return formatAmount(amount);
  const [whole, fraction = ""] = String(s).split(".");
  const stepMinor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  const minor = amount * stepMinor;
  const decimals = stepMinor % 100 === 0 ? 0 : stepMinor % 10 === 0 ? 1 : 2;
  const text = formatAmount(minor);
  return decimals === 2
    ? text
    : text.slice(0, text.length - (2 - decimals) - (decimals === 0 ? 1 : 0));
}

/** 发红包的人看到的金额：按最小单位写，带上单位。 */
function moneyText(hongbao) {
  const unit = hongbao.unit ?? "LDC";
  return (amount) => `${formatUnits(amount, hongbao.step)} ${unit}`;
}

/**
 * 三个难度每颗的基础奖励（最小单位）：自己定的直接读；按预算的按“平均每人预算 ÷ 期望倍数”
 * 算，四舍五入，至少 1 个最小单位。默认预算 100 分（1 LDC）→ 8 / 14 / 20 分。
 * 奖池（hongbao.total）只决定大约够几个人，不写进基础奖励里。
 */
function baseOf(params) {
  if (params.mode === "custom") {
    return [Number(params.b2) || 1, Number(params.b3) || 1, Number(params.b4) || 1];
  }
  const per = Math.max(1, Number(params.per) || 100);
  return EV.map((e) => Math.max(1, Math.round(per / e)));
}

/** 共用状态：b 三个难度的基础奖励；top 前十名；paid 领到奖励的人数；eaten 大家吃掉的糖。 */
function normalizeState(raw, params) {
  const base = raw && typeof raw === "object" ? raw : {};
  return {
    b: Array.isArray(base.b) && base.b.length === 3 ? base.b : baseOf(params),
    top: Array.isArray(base.top) ? base.top : [],
    paid: Number(base.paid) || 0,
    eaten: Number(base.eaten) || 0,
  };
}

/** 公开数据：大家都看得到（排行榜、吃掉的糖）。 */
function publicView(state, fmt) {
  const top = state.top ?? [];
  const best = top[0] ? ` · 最高 ${fmt(top[0].amount)}` : "";
  return {
    summary: `已吃 ${state.eaten} 颗 · ${state.paid} 人领到奖励${best}`,
    data: {
      v: 1,
      rates: state.b,
      eaten: state.eaten,
      paid: state.paid,
      top,
    },
  };
}

/** 只给本人看的数据（网页照着画）：下一位的倍率、已吃的糖、这次的连吃结果、结束信息。 */
function viewOf(ps, pending, batch, over, fmt) {
  const mult = multOf(ps.safe + 1);
  const summary = over
    ? over.reason === "poison"
      ? over.amount > 0
        ? `吃到毒药了，${fmt(over.amount)} 清零`
        : "吃到毒药了，清零结束"
      : over.reason === "cash"
        ? over.amount > 0
          ? `提前领走 ${fmt(over.amount)}`
          : "没吃到糖，已结束"
        : over.reason === "pool"
          ? `奖池分完了，领走 ${fmt(over.amount)}`
          : `吃完了所有安全糖，领走 ${fmt(over.amount)}`
    : `已吃 ${ps.safe} 颗 · 待结算 ${fmt(pending)} · 下一颗 ×${mult}`;
  return {
    summary,
    data: {
      v: 1,
      phase: over ? "over" : "playing",
      d: ps.d,
      safe: ps.safe,
      mult,
      pending: over ? 0 : pending,
      eaten: ps.eaten,
      batch: batch ?? null,
      over: over
        ? { reason: over.reason, amount: over.amount, poison: ps.poison ?? [] }
        : null,
    },
  };
}

/** 结算后更新共用状态：领到钱的进前十名。 */
function settledState(state, amount, d, safe, user) {
  const top = state.top.slice();
  let paid = state.paid;
  if (amount > 0) {
    paid += 1;
    top.push({ name: user.name, amount, safe, d });
    top.sort((a, b) => b.amount - a.amount);
    if (top.length > 10) top.length = 10;
  }
  return { ...state, top, paid };
}

/** 在剩下的 49 颗里随机放 d 颗毒药（第一颗一定安全）。 */
function placePoison(random, first, d) {
  const rest = [];
  for (let n = 1; n <= CANDIES; n += 1) if (n !== first) rest.push(n);
  return random
    .shuffle(rest)
    .slice(0, d)
    .sort((a, b) => a - b);
}

/** 看懂输入：选难度、吃糖（1–5 个编号）、提前领走；也认手打的写法。 */
function parseCommand(text) {
  const start = /^(?:start|开始|选难度|难度|d)\s*(\d+)$/.exec(text);
  if (start) return { kind: "start", d: Number(start[1]) };
  if (/^(?:cash|领|领取|领奖|结束|收手|提前结束|不要了)$/.test(text))
    return { kind: "cash" };
  if (text === "简单") return { kind: "start", d: 2 };
  if (text === "普通") return { kind: "start", d: 3 };
  if (text === "困难") return { kind: "start", d: 4 };
  if (/^(?:eat|吃糖|吃)$/.test(text)) return { kind: "eat", picks: [] };
  const body = text.replace(/^(?:eat|吃糖|吃)\s*/, "").trim();
  if (/^\d{1,2}(?:[\s,，、]+\d{1,2})*$/.test(body))
    return { kind: "eat", picks: body.split(/[\s,，、]+/).map(Number) };
  return null;
}

/** 选好难度：第一颗一定安全，毒药等吃完第一颗再放。 */
function startVerdict(d, fmt) {
  const ps = { d, poison: null, eaten: [], safe: 0 };
  return {
    message: `难度${DIFF[d]}：49 颗里有 ${d} 颗毒药，第一颗一定安全。选糖吃吧`,
    player: { state: ps, view: viewOf(ps, 0, null, null, fmt) },
  };
}

/**
 * 每次有人提交，平台调用一次。
 * @param {import("./judge").Submission} submission
 * @param {import("./judge").Tools} tools
 * @returns {import("./judge").Verdict}
 */
export function judge(submission, tools) {
  const { user, player, hongbao } = submission;
  const unit = hongbao.unit ?? "LDC";
  const fmt = (n) => `${tools.money.format(n)} ${unit}`;
  const state = normalizeState(submission.state, submission.params);
  const ps = player.state;
  const cmd = parseCommand(tools.text.normalize(submission.input));

  if (user.attempts >= MAX_ATTEMPTS && cmd?.kind !== "cash")
    return { message: "提交次数太多了，输入“领”领取奖励吧" };

  if (cmd?.kind === "start") {
    if (ps) return { message: "难度已经选好了，直接选糖吃吧" };
    if (!DIFF[cmd.d])
      return { message: "难度只能选 2（简单）、3（普通）、4（困难）" };
    return startVerdict(cmd.d, fmt);
  }

  if (cmd?.kind === "cash") {
    if (!ps) return { message: "还没开始，先选难度：2 简单 / 3 普通 / 4 困难" };
    const pending = player.pending;
    const view = viewOf(ps, 0, null, { reason: "cash", amount: pending }, fmt);
    if (pending <= 0)
      return {
        settle: true,
        message: "还没吃到糖，没有奖励，已结束",
        player: { view },
      };
    const next = settledState(state, pending, ps.d, ps.safe, user);
    return {
      settle: true,
      message: `提前领走 ${fmt(pending)}`,
      player: { view },
      state: next,
      view: publicView(next, fmt),
      announce: `提前领走 ${fmt(pending)}`,
    };
  }

  if (cmd?.kind === "eat") {
    if (!ps) {
      // 还没选难度：直接打 2 / 3 / 4 当作选难度。
      if (cmd.picks.length === 1 && DIFF[cmd.picks[0]])
        return startVerdict(cmd.picks[0], fmt);
      return { message: "先选难度：2 简单 / 3 普通 / 4 困难" };
    }
    const picks = cmd.picks;
    if (picks.length === 0) return { message: "要吃第几颗？输入 1–50 的数字" };
    if (picks.length > MAX_EAT) return { message: `一次最多吃 ${MAX_EAT} 颗` };
    if (picks.some((n) => !Number.isInteger(n) || n < 1 || n > CANDIES))
      return { message: `糖的编号是 1–${CANDIES}` };
    if (new Set(picks).size !== picks.length)
      return { message: "同一颗糖不能选两次" };
    const eatenSet = new Set(ps.eaten.map((item) => item.n));
    const already = picks.find((n) => eatenSet.has(n));
    if (already !== undefined) return { message: `第 ${already} 颗已经吃过了` };

    // 按顺序吃：第一颗安全并放毒；中途吃到毒药就停；奖池不够也停。
    const d = ps.d;
    const base = state.b[d - 2];
    let poison = ps.poison;
    let safe = ps.safe;
    const eaten = ps.eaten.slice();
    const batch = [];
    let add = 0;
    let room = hongbao.unclaimed;
    let hit = null;
    let capped = false;
    let cleared = false;

    for (const n of picks) {
      if (!poison) poison = placePoison(tools.random, n, d);
      if (poison.includes(n)) {
        hit = n;
        batch.push({ n, ok: false });
        break;
      }
      safe += 1;
      const m = multOf(safe);
      const want = base * m;
      const got = Math.min(want, room);
      room -= got;
      add += got;
      eaten.push({ n, r: got, m });
      batch.push({ n, ok: true, r: got, m });
      if (got < want) {
        capped = true;
        break;
      }
      if (safe === CANDIES - d) {
        cleared = true;
        break;
      }
    }
    if (!hit && !cleared && room <= 0) capped = true;

    const pstate = { d, poison, eaten, safe };
    const safeCount = batch.filter((item) => item.ok).length;
    const eatenTotal = { ...state, eaten: state.eaten + safeCount };

    if (hit !== null) {
      // 吃到毒药：待结算全部清零，结算 0。这一批前面吃到的安全糖（add）也一起清零，
      // 清零的总数是 player.pending + add；这一批的 add 不发了，净变化只是把原来的
      // 待结算扣到 0（add: -player.pending）。
      const lost = player.pending + add;
      return {
        add: -player.pending,
        settle: true,
        message:
          lost > 0
            ? `吃到毒药了！${fmt(lost)} 清零了`
            : "吃到毒药了！清零结束",
        player: { state: pstate, view: viewOf(pstate, 0, batch, { reason: "poison", amount: lost }, fmt) },
        state: eatenTotal,
        view: publicView(eatenTotal, fmt),
        ...(lost > 0 ? { announce: `吃到毒药，${fmt(lost)} 清零了` } : {}),
      };
    }

    const pendingAfter = player.pending + add;

    if (cleared || capped) {
      const reason = cleared ? "cleared" : "pool";
      const next = settledState(eatenTotal, pendingAfter, d, safe, user);
      return {
        add,
        settle: true,
        message: cleared
          ? `吃完了所有安全糖！领走 ${fmt(pendingAfter)}`
          : `奖池被领完了，按现在的 ${fmt(pendingAfter)} 结算`,
        player: { state: pstate, view: viewOf(pstate, 0, batch, { reason, amount: pendingAfter }, fmt) },
        state: next,
        view: publicView(next, fmt),
        announce: cleared
          ? `吃完了所有安全糖，领走 ${fmt(pendingAfter)}`
          : `奖池被领完了，领走 ${fmt(pendingAfter)}`,
      };
    }

    const last = batch[batch.length - 1];
    const nextMult = multOf(safe + 1);
    const head =
      batch.length === 1
        ? `安全！+${fmt(add)}（×${last.m}）`
        : `连吃 ${batch.length} 颗都安全！+${fmt(add)}`;
    return {
      add,
      message: nextMult > multOf(safe) ? `${head} 下一颗 ×${nextMult} 了！` : head,
      player: { state: pstate, view: viewOf(pstate, pendingAfter, batch, null, fmt) },
      state: eatenTotal,
      view: publicView(eatenTotal, fmt),
    };
  }

  return {
    message: "没听懂：选难度输入 2 / 3 / 4，吃糖输入 1–50 的数字，提前结束输入“领”",
  };
}

/**
 * 开放时跑一次：算好三个难度的基础奖励，放进共用 state。
 * @param {import("./judge").Params} params
 * @param {import("./judge").Pick<import("./judge").Submission["hongbao"], "title" | "total" | "count" | "minEach" | "unit" | "step" | "points">} hongbao
 */
export function setup(params, hongbao) {
  const state = {
    b: baseOf(params),
    top: [],
    paid: 0,
    eaten: 0,
  };
  return { state, view: publicView(state, moneyText(hongbao)) };
}

/**
 * 发红包的人填参数时检查：奖池够不够、预算合不合理。
 * @param {import("./judge").Params} params
 * @param {import("./judge").Pick<import("./judge").Submission["hongbao"], "title" | "total" | "count" | "minEach" | "unit" | "step" | "points">} hongbao
 * @returns {import("./judge").ParamProblem[]}
 */
export function check(params, hongbao) {
  const problems = [];
  const total = hongbao.total;
  const fmt = moneyText(hongbao);
  if (params.mode === "custom") {
    const keys = ["b2", "b3", "b4"];
    const b = [params.b2, params.b3, params.b4].map(Number);
    for (let i = 0; i < 3; i += 1) {
      if (!Number.isSafeInteger(b[i]) || b[i] < 1)
        problems.push({ key: keys[i], message: "每颗奖励至少 1 个最小单位" });
      else if (total < b[i])
        problems.push({ key: keys[i], message: `奖池还不够一颗的奖励（${fmt(b[i])}）` });
    }
    return problems;
  }
  const per = Number(params.per);
  if (!Number.isSafeInteger(per) || per < 1) {
    problems.push({ key: "per", message: "平均每人预算至少 1 个最小单位" });
    return problems;
  }
  const b = baseOf(params);
  const perPlayer = Math.max(...b.map((x, i) => x * EV[i]));
  if (total < perPlayer)
    problems.push({
      key: "per",
      message: `奖池还不够一个人的奖励（约 ${fmt(Math.round(perPlayer))}），加大奖池或调低预算`,
    });
  return problems;
}

/**
 * 发红包的人边填边看的说明：每个难度每颗多少、平均每人约多少、奖池大约够几人。
 * 奖池一改，hints 和 summary 里的“大约够几人”跟着变（网站会用新的奖池重新问一次）。
 * @param {import("./judge").Params} params
 * @param {import("./judge").Pick<import("./judge").Submission["hongbao"], "title" | "total" | "count" | "minEach" | "unit" | "step" | "points">} hongbao
 * @returns {import("./judge").Explanation}
 */
export function explain(params, hongbao) {
  const total = hongbao.total;
  const fmt = moneyText(hongbao);
  const b = baseOf(params);
  const ev = b.map((x, i) => Math.round(x * EV[i]));
  const enough = Math.floor(total / Math.max(...ev));
  const hints = {};
  const warnings = {};
  if (params.mode === "custom") {
    hints.b2 = `平均每人约 ${fmt(ev[0])}（按最优停手）`;
    hints.b3 = `平均每人约 ${fmt(ev[1])}（按最优停手）`;
    hints.b4 = `平均每人约 ${fmt(ev[2])}（按最优停手）`;
  } else {
    const per = Math.max(1, Number(params.per) || 100);
    hints.per = `奖池 ${fmt(total)} ÷ 每人 ${fmt(per)} ≈ 够 ${enough} 人`;
    if (per < EV[0] / 2)
      warnings.per = `预算太低：每颗最少 ${fmt(1)} 起，实际大约够 ${enough} 人`;
  }
  return {
    hints,
    warnings,
    summary: [
      `每颗基础：简单 ${fmt(b[0])} · 普通 ${fmt(b[1])} · 困难 ${fmt(b[2])}`,
      `平均每人约 ${fmt(ev[0])} / ${fmt(ev[1])} / ${fmt(ev[2])}（简单 / 普通 / 困难）`,
      `按最优停手算，奖池 ${fmt(total)} 大约够 ${enough} 人`,
    ],
  };
}
