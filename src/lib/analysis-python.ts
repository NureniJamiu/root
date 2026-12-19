/**
 * Inspectable, self-contained Python templates for the Phase 1 quantitative
 * suite (`data-workspace-decisions.md` §4a, §4c, §5a).
 *
 * Every generated script embeds the exact parameters, dataset version hash,
 * and selected data rows it runs on, so a researcher or supervisor can copy
 * the script out of the platform and run it with a stock `python3` (standard
 * library only) to reproduce the result. No statistical work is done by an
 * LLM, and no external Python packages are required.
 */

import type {
  AnalysisResultPayload,
  AnalysisExecutionInput,
  AnalysisRunnerResult,
  AssumptionCheck,
  QuantitativeTechnique,
} from './analysis-methods';

export const PHASE1_SCRIPT_VERSION = 'root-python-phase1-1';

export interface AnalysisScriptMetadata {
  readonly projectId: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly title: string;
}

function pythonJsonLiteral(value: unknown): string {
  return JSON.stringify(JSON.stringify(value));
}

export function buildAnalysisScript(
  metadata: AnalysisScriptMetadata,
  input: AnalysisExecutionInput,
): string {
  const selectedColumns = input.columns.map((c) => c.name);
  const rows = input.rows.map((row) => selectedColumns.map((name) => row[name] ?? ''));
  const embedded = {
    meta: { ...metadata, scriptVersion: PHASE1_SCRIPT_VERSION },
    technique: input.technique,
    columns: input.columns,
    options: input.options,
    rows,
  };
  return `#!/usr/bin/env python3
# Root Phase 1 quantitative analysis — generated, inspectable, self-contained.
# Reproduce outside Root with: python3 analysis.py
# The embedded rows are the selected columns of the exact dataset version named below.
import json
import math

SCRIPT_VERSION = ${JSON.stringify(PHASE1_SCRIPT_VERSION)}
PAYLOAD = json.loads(${pythonJsonLiteral(embedded)})
META = PAYLOAD["meta"]
TECHNIQUE = PAYLOAD["technique"]
COLUMNS = PAYLOAD["columns"]
OPTIONS = PAYLOAD["options"]
MATRIX = PAYLOAD["rows"]


def col_index(name):
    for i, c in enumerate(COLUMNS):
        if c["name"] == name:
            return i
    raise ValueError("missing column " + name)


def column(role=None, name=None):
    idx = col_index(name) if name is not None else next(col_index(c["name"]) for c in COLUMNS if c["role"] == role)
    return [row[idx] for row in MATRIX]


def clean_numbers(values):
    out = []
    for v in values:
        if v is None:
            continue
        s = str(v).strip()
        if s == "":
            continue
        try:
            n = float(s)
        except ValueError:
            continue
        if math.isfinite(n):
            out.append(n)
    return out


def parse_numeric_row(row, indexes):
    out = []
    for idx in indexes:
        s = str(row[idx]).strip() if row[idx] is not None else ""
        if s == "":
            return None
        try:
            n = float(s)
        except ValueError:
            return None
        if not math.isfinite(n):
            return None
        out.append(n)
    return out


def mean(xs):
    return sum(xs) / len(xs) if xs else None


def variance(xs, ddof=1):
    n = len(xs)
    if n <= ddof:
        return None
    m = mean(xs)
    return sum((x - m) ** 2 for x in xs) / (n - ddof)


def sd(xs, ddof=1):
    v = variance(xs, ddof)
    return math.sqrt(v) if v is not None else None


def median(xs):
    if not xs:
        return None
    s = sorted(xs)
    n = len(s)
    mid = n // 2
    if n % 2 == 1:
        return s[mid]
    return (s[mid - 1] + s[mid]) / 2.0


def quantile(xs, q):
    if not xs:
        return None
    s = sorted(xs)
    h = (len(s) - 1) * q
    lo = math.floor(h)
    hi = math.ceil(h)
    if lo == hi:
        return s[int(h)]
    return s[lo] + (h - lo) * (s[hi] - s[lo])


def rnd(x, digits=8):
    if x is None:
        return None
    try:
        if not math.isfinite(x):
            return None
    except TypeError:
        return x
    if abs(x) < 1e-12:
        return 0.0
    return round(x, digits)


def norm_cdf(z):
    return 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))


def _betacf(a, b, x):
    maxit = 300
    eps = 3e-14
    fpmin = 1e-300
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, maxit + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def betai(a, b, x):
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    bt = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log(1.0 - x))
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def t_two_sided_p(t, df):
    if df <= 0:
        return None
    if t is None or not math.isfinite(t):
        return None
    x = df / (df + t * t)
    return max(0.0, min(1.0, betai(df / 2.0, 0.5, x)))


def t_cdf(t, df):
    p_two = t_two_sided_p(t, df)
    if p_two is None:
        return None
    if t >= 0:
        return 1.0 - p_two / 2.0
    return p_two / 2.0


def t_critical(alpha, df):
    lo, hi = 0.0, 200.0
    target = 1.0 - alpha / 2.0
    for _ in range(120):
        mid = (lo + hi) / 2.0
        if t_cdf(mid, df) < target:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def f_p_value(f, df1, df2):
    if f is None or f <= 0 or df1 <= 0 or df2 <= 0:
        return None
    x = df2 / (df2 + df1 * f)
    return max(0.0, min(1.0, betai(df2 / 2.0, df1 / 2.0, x)))


def chi2_p_value(chi2, df):
    if df <= 0:
        return None
    if chi2 <= 0:
        return 1.0
    a = df / 2.0
    x = chi2 / 2.0
    if x < a + 1.0:
        ap = a
        summ = 1.0 / a
        delta = summ
        for _ in range(1000):
            ap += 1.0
            delta *= x / ap
            summ += delta
            if abs(delta) < abs(summ) * 1e-14:
                break
        p_low = summ * math.exp(-x + a * math.log(x) - math.lgamma(a))
        return max(0.0, min(1.0, 1.0 - p_low))
    b = x + 1.0 - a
    c = 1e300
    d = 1.0 / b
    h = d
    for i in range(1, 1000):
        an = -i * (i - a)
        b += 2.0
        d = an * d + b
        if abs(d) < 1e-300:
            d = 1e-300
        c = b + an / c
        if abs(c) < 1e-300:
            c = 1e-300
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-14:
            break
    q = math.exp(-x + a * math.log(x) - math.lgamma(a)) * h
    return max(0.0, min(1.0, q))


def rankdata(values):
    # Average ranks for ties, 1-based.
    indexed = sorted(enumerate(values), key=lambda pair: pair[1])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(indexed):
        j = i
        while j + 1 < len(indexed) and indexed[j + 1][1] == indexed[i][1]:
            j += 1
        avg = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            ranks[indexed[k][0]] = avg
        i = j + 1
    return ranks


def tie_correction(values):
    counts = {}
    for v in values:
        counts[v] = counts.get(v, 0) + 1
    return sum(c ** 3 - c for c in counts.values() if c > 1)


def pearson_r(xs, ys):
    n = len(xs)
    if n < 2:
        return None
    mx = mean(xs)
    my = mean(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    if sxx <= 0 or syy <= 0:
        return None
    return sxy / math.sqrt(sxx * syy)


def solve_linear(a, b):
    n = len(a)
    m = [list(a[i]) + [b[i]] for i in range(n)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[pivot][col]) < 1e-12:
            raise ValueError("singular matrix")
        m[col], m[pivot] = m[pivot], m[col]
        pv = m[col][col]
        for j in range(col, n + 1):
            m[col][j] /= pv
        for r in range(n):
            if r == col:
                continue
            factor = m[r][col]
            if factor == 0:
                continue
            for j in range(col, n + 1):
                m[r][j] -= factor * m[col][j]
    return [m[i][n] for i in range(n)]


def invert_matrix(a):
    n = len(a)
    m = [list(a[i]) + [1.0 if i == j else 0.0 for j in range(n)] for i in range(n)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[pivot][col]) < 1e-12:
            raise ValueError("singular matrix")
        m[col], m[pivot] = m[pivot], m[col]
        pv = m[col][col]
        for j in range(2 * n):
            m[col][j] /= pv
        for r in range(n):
            if r == col:
                continue
            factor = m[r][col]
            if factor == 0:
                continue
            for j in range(2 * n):
                m[r][j] -= factor * m[col][j]
    return [row[n:] for row in m]


def assumption(id_, label, passed, detail, statistic=None, p_value=None):
    out = {"id": id_, "label": label, "passed": passed, "detail": detail}
    if statistic is not None:
        out["statistic"] = rnd(statistic)
    if p_value is not None:
        out["pValue"] = rnd(p_value, 12)
    return out


def one_way_anova(groups):
    all_values = [v for g in groups for v in g]
    n = len(all_values)
    k = len(groups)
    grand = mean(all_values)
    ss_between = sum(len(g) * (mean(g) - grand) ** 2 for g in groups)
    ss_within = sum(sum((x - mean(g)) ** 2 for x in g) for g in groups)
    df_between = k - 1
    df_within = n - k
    if df_between <= 0 or df_within <= 0:
        return None
    ms_between = ss_between / df_between
    ms_within = ss_within / df_within
    f = ms_between / ms_within if ms_within > 0 else None
    p = f_p_value(f, df_between, df_within) if f is not None else None
    return {
        "n": n,
        "k": k,
        "ss_between": ss_between,
        "ss_within": ss_within,
        "df_between": df_between,
        "df_within": df_within,
        "ms_between": ms_between,
        "ms_within": ms_within,
        "f": f,
        "p": p,
        "eta_squared": ss_between / (ss_between + ss_within) if (ss_between + ss_within) > 0 else None,
    }


def levene_test(groups):
    deviations = [[abs(x - median(g)) for x in g] for g in groups if g]
    if len(deviations) < 2:
        return None
    res = one_way_anova(deviations)
    if res is None:
        return None
    return res["f"], res["p"]


def emit(summary, stats, tables, assumptions, warnings=None):
    print(json.dumps({
        "scriptVersion": SCRIPT_VERSION,
        "result": {
            "summary": summary,
            "statistics": stats,
            "tables": tables,
            "warnings": warnings or [],
        },
        "assumptions": assumptions,
    }))


def stat(id_, label, value, method=None):
    out = {"id": id_, "label": label, "value": rnd(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else value}
    if method:
        out["method"] = method
    return out


def run():
    alpha = float(OPTIONS.get("alpha", 0.05))
    if TECHNIQUE == "descriptives":
        role_cols = [c for c in COLUMNS if c["role"] == "variable"]
        stats = []
        tables = []
        warnings = []
        rows_table = []
        for c in role_cols:
            raw = [row[col_index(c["name"])] for row in MATRIX]
            nums = clean_numbers(raw)
            nonempty = [str(v).strip() for v in raw if v is not None and str(v).strip() != ""]
            if nums:
                m = mean(nums)
                s = sd(nums)
                med = median(nums)
                q1 = quantile(nums, 0.25)
                q3 = quantile(nums, 0.75)
                rows_table.append([
                    c["name"], len(nums), len(raw) - len(nonempty), rnd(m), rnd(s),
                    rnd(med), rnd(q1), rnd(q3), rnd(q3 - q1 if q1 is not None and q3 is not None else None),
                    rnd(min(nums)), rnd(max(nums)),
                ])
                stats.append(stat(c["name"] + "_mean", c["name"] + " mean", m))
                stats.append(stat(c["name"] + "_sd", c["name"] + " SD", s))
                stats.append(stat(c["name"] + "_median", c["name"] + " median", med))
                counts = {}
                for v in nonempty:
                    counts[v] = counts.get(v, 0) + 1
                freq_rows = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:12]
                tables.append({
                    "id": "freq_" + c["name"],
                    "title": "Frequencies: " + c["name"],
                    "columns": ["Value", "Count", "Percent"],
                    "rows": [[k, v, rnd(100.0 * v / len(nonempty))] for k, v in freq_rows],
                })
            else:
                rows_table.append([c["name"], 0, len(raw) - len(nonempty), None, None, None, None, None, None, None, None])
                warnings.append("Column " + c["name"] + " has no numeric values.")
        tables.insert(0, {
            "id": "descriptive_summary",
            "title": "Descriptive statistics",
            "columns": ["Variable", "N", "Missing", "Mean", "SD", "Median", "Q1", "Q3", "IQR", "Min", "Max"],
            "rows": rows_table,
        })
        emit(
            "Descriptive summary for " + str(len(role_cols)) + " variable(s) across " + str(len(MATRIX)) + " row(s).",
            stats,
            tables,
            [assumption("missingness", "Missing values", None, "Missing values are reported per variable and are never imputed.")],
            warnings,
        )
        return

    if TECHNIQUE == "cronbach-alpha":
        item_cols = [c for c in COLUMNS if c["role"] == "item"]
        indexes = [col_index(c["name"]) for c in item_cols]
        complete = [r for r in (parse_numeric_row(row, indexes) for row in MATRIX) if r is not None]
        n = len(complete)
        k = len(item_cols)
        if n < 2 or k < 2:
            raise ValueError("Cronbach's alpha needs at least 2 complete rows and 2 items.")
        item_vars = [variance([r[j] for r in complete]) for j in range(k)]
        totals = [sum(r) for r in complete]
        total_var = variance(totals)
        alpha_value = None
        if total_var and total_var > 0:
            alpha_value = (k / (k - 1.0)) * (1.0 - sum(item_vars) / total_var)
        item_rows = []
        for j, c in enumerate(item_cols):
            rest = [totals[i] - complete[i][j] for i in range(n)]
            rest_var = variance(rest)
            rest_item_var = variance([complete[i][j] for i in range(n)])
            if rest_var and rest_item_var:
                alpha_drop = ((k - 1) / (k - 2.0)) * (1.0 - (sum(item_vars) - item_vars[j]) / rest_var) if k > 2 else None
                citc = pearson_r([complete[i][j] for i in range(n)], rest)
            else:
                alpha_drop = None
                citc = None
            item_rows.append([c["name"], rnd(mean([complete[i][j] for i in range(n)])), rnd(sd([complete[i][j] for i in range(n)])), rnd(citc), rnd(alpha_drop)])
        emit(
            "Cronbach's alpha = " + ("n/a" if alpha_value is None else str(rnd(alpha_value, 4))) + " across " + str(k) + " items (listwise N=" + str(n) + ").",
            [
                stat("cronbach_alpha", "Cronbach's alpha", alpha_value),
                stat("n", "Complete cases (N)", n),
                stat("items", "Items (k)", k),
            ],
            [
                {
                    "id": "item_total",
                    "title": "Item-total statistics",
                    "columns": ["Item", "Mean", "SD", "Item-rest correlation", "Alpha if item dropped"],
                    "rows": item_rows,
                }
            ],
            [
                assumption("items", "Scale items", k >= 2, str(k) + " items supplied."),
                assumption("n", "Sample size", n >= 2, str(n) + " complete cases."),
            ],
            ["Cronbach's alpha assumes a reflective, unidimensional scale; inspect item-rest correlations for weak items."],
        )
        return

    if TECHNIQUE in ("pearson", "spearman"):
        cols = [c for c in COLUMNS if c["role"] == "variable"]
        if len(cols) != 2:
            raise ValueError("Correlation needs exactly two variables.")
        idx = [col_index(c["name"]) for c in cols]
        pairs = [r for r in (parse_numeric_row(row, idx) for row in MATRIX) if r is not None]
        n = len(pairs)
        if n < 3:
            raise ValueError("Correlation needs at least 3 complete paired observations.")
        xs = [p[0] for p in pairs]
        ys = [p[1] for p in pairs]
        method = "Pearson" if TECHNIQUE == "pearson" else "Spearman"
        if TECHNIQUE == "spearman":
            xs_used, ys_used = rankdata(xs), rankdata(ys)
        else:
            xs_used, ys_used = xs, ys
        r = pearson_r(xs_used, ys_used)
        if r is None:
            raise ValueError("Correlation is undefined because one variable has zero variance.")
        t = r * math.sqrt((n - 2.0) / max(1e-15, 1.0 - r * r))
        p_val = t_two_sided_p(t, n - 2)
        z = math.atanh(max(-0.999999999, min(0.999999999, r)))
        se_z = 1.0 / math.sqrt(n - 3.0) if n > 3 else None
        zcrit = 1.959963984540054 if alpha == 0.05 else None
        if se_z is not None:
            if zcrit is None:
                # Inverse normal CDF via bisection for arbitrary alpha.
                lo, hi = 0.0, 10.0
                for _ in range(100):
                    mid = (lo + hi) / 2
                    if norm_cdf(mid) < 1.0 - alpha / 2.0:
                        lo = mid
                    else:
                        hi = mid
                zcrit = (lo + hi) / 2
            ci_low = math.tanh(z - zcrit * se_z)
            ci_high = math.tanh(z + zcrit * se_z)
        else:
            ci_low = ci_high = None
        emit(
            method + " correlation between " + cols[0]["name"] + " and " + cols[1]["name"] + ": r = " + str(rnd(r, 4)) + " (p = " + str(rnd(p_val, 4)) + ", N=" + str(n) + ").",
            [
                stat("r", method + " r", r),
                stat("p", "Two-sided p-value", p_val),
                stat("n", "Complete pairs (N)", n),
                stat("df", "Degrees of freedom", n - 2),
                stat("ci_low", str(100 * (1 - alpha)) + "% CI lower", ci_low),
                stat("ci_high", str(100 * (1 - alpha)) + "% CI upper", ci_high),
                stat("t", "t statistic", t),
            ],
            [
                {
                    "id": "correlation_summary",
                    "title": "Correlation summary",
                    "columns": ["Variable 1", "Variable 2", "N", "r", "p"],
                    "rows": [[cols[0]["name"], cols[1]["name"], n, rnd(r), rnd(p_val, 12)]],
                }
            ],
            [
                assumption("linearity", "Linearity", None, "Inspect the scatter plot; correlation measures a linear/monotonic association only."),
                assumption("normality", "Bivariate normality", None, "Large-sample inference is shown; inspect data distribution for small N."),
            ],
        )
        return

    if TECHNIQUE in ("welch-t", "mann-whitney", "anova", "kruskal-wallis"):
        outcome_col = next(c for c in COLUMNS if c["role"] == "outcome")
        group_col = next(c for c in COLUMNS if c["role"] == "group")
        oi = col_index(outcome_col["name"])
        gi = col_index(group_col["name"])
        pairs = []
        for row in MATRIX:
            group_val = str(row[gi]).strip() if row[gi] is not None else ""
            num_row = parse_numeric_row(row, [oi])
            if group_val == "" or num_row is None:
                continue
            pairs.append((group_val, num_row[0]))
        groups_map = {}
        for g, v in pairs:
            groups_map.setdefault(g, []).append(v)
        groups = sorted(groups_map.items(), key=lambda kv: kv[0])
        if len(groups) < 2:
            raise ValueError("This test needs at least two groups with numeric outcome values.")
        if TECHNIQUE in ("welch-t", "mann-whitney") and len(groups) != 2:
            raise ValueError("This test compares exactly two groups; use ANOVA or Kruskal-Wallis for more groups.")
        if TECHNIQUE == "welch-t":
            (g1, a), (g2, b) = groups[0], groups[1]
            n1, n2 = len(a), len(b)
            if n1 < 2 or n2 < 2:
                raise ValueError("Each group needs at least 2 observations for Welch's t-test.")
            m1, m2 = mean(a), mean(b)
            v1, v2 = variance(a), variance(b)
            se2 = v1 / n1 + v2 / n2
            t = (m1 - m2) / math.sqrt(se2) if se2 > 0 else None
            df = (se2 ** 2) / ((v1 / n1) ** 2 / (n1 - 1) + (v2 / n2) ** 2 / (n2 - 1)) if se2 > 0 else None
            p_val = t_two_sided_p(t, df) if t is not None and df else None
            diff = m1 - m2
            tc = t_critical(alpha, df) if df else None
            ci_low = diff - tc * math.sqrt(se2) if tc is not None else None
            ci_high = diff + tc * math.sqrt(se2) if tc is not None else None
            lev = levene_test([a, b])
            stats = [
                stat("mean_1", "Mean: " + g1, m1),
                stat("mean_2", "Mean: " + g2, m2),
                stat("mean_diff", "Mean difference (" + g1 + " − " + g2 + ")", diff),
                stat("t", "Welch t", t),
                stat("df", "Welch df", df),
                stat("p", "Two-sided p-value", p_val),
                stat("ci_low", str(100 * (1 - alpha)) + "% CI lower", ci_low),
                stat("ci_high", str(100 * (1 - alpha)) + "% CI upper", ci_high),
                stat("sd_1", "SD: " + g1, math.sqrt(v1) if v1 is not None else None),
                stat("sd_2", "SD: " + g2, math.sqrt(v2) if v2 is not None else None),
            ]
            emit(
                "Welch t-test comparing " + outcome_col["name"] + " across " + group_col["name"] + " (" + g1 + " vs " + g2 + "): t(" + str(rnd(df, 2)) + ") = " + str(rnd(t, 4)) + ", p = " + str(rnd(p_val, 4)) + ".",
                stats,
                [
                    {
                        "id": "group_summary",
                        "title": "Group summary",
                        "columns": ["Group", "N", "Mean", "SD", "Median"],
                        "rows": [[g, len(vals), rnd(mean(vals)), rnd(sd(vals)), rnd(median(vals))] for g, vals in groups],
                    }
                ],
                [
                    assumption("homogeneity", "Homogeneity of variance", (lev[1] is None or lev[1] >= alpha) if lev else None, "Brown-Forsythe/Levene test on absolute median deviations." + ("" if not lev else " F=" + str(rnd(lev[0], 3)) + ", p=" + str(rnd(lev[1], 4)) + "."), lev[0] if lev else None, lev[1] if lev else None),
                    assumption("normality", "Approximate normality", None, "Welch's test is robust to unequal variances; inspect group distributions, especially at small N."),
                ],
            )
            return

        if TECHNIQUE == "mann-whitney":
            (g1, a), (g2, b) = groups[0], groups[1]
            n1, n2 = len(a), len(b)
            combined = a + b
            ranks = rankdata(combined)
            r1 = sum(ranks[:n1])
            u1 = r1 - n1 * (n1 + 1) / 2.0
            u2 = n1 * n2 - u1
            u = min(u1, u2)
            mu = n1 * n2 / 2.0
            tie = tie_correction(combined)
            n = n1 + n2
            var = (n1 * n2 / 12.0) * ((n + 1) - tie / (n * (n - 1))) if n > 1 else 0
            if var > 0:
                z = (u1 - mu) / math.sqrt(var)
                p_val = 2.0 * (1.0 - norm_cdf(abs(z)))
            else:
                z = None
                p_val = None
            rank_biserial = 2.0 * u1 / (n1 * n2) - 1.0 if n1 * n2 else None
            emit(
                "Mann-Whitney U comparing " + outcome_col["name"] + " across " + group_col["name"] + " (" + g1 + " vs " + g2 + "): U = " + str(rnd(u, 2)) + ", p = " + str(rnd(p_val, 4)) + ".",
                [
                    stat("u", "Mann-Whitney U", u),
                    stat("u1", "U (" + g1 + ")", u1),
                    stat("u2", "U (" + g2 + ")", u2),
                    stat("z", "Normal approximation z", z),
                    stat("p", "Two-sided p-value", p_val),
                    stat("effect_size", "Rank-biserial correlation", rank_biserial),
                ],
                [
                    {
                        "id": "group_summary",
                        "title": "Group summary",
                        "columns": ["Group", "N", "Median", "Mean rank"],
                        "rows": [[g1, n1, rnd(median(a)), rnd(r1 / n1)], [g2, n2, rnd(median(b)), rnd((sum(ranks) - r1) / n2)]],
                    }
                ],
                [
                    assumption("independence", "Independent observations", None, "Groups must come from independent samples."),
                    assumption("ties", "Tie handling", True, "Average ranks with tie correction were applied."),
                ],
            )
            return

        if TECHNIQUE == "anova":
            res = one_way_anova([vals for _, vals in groups])
            if res is None:
                raise ValueError("ANOVA needs at least two groups and more observations than groups.")
            lev = levene_test([vals for _, vals in groups])
            emit(
                "One-way ANOVA of " + outcome_col["name"] + " across " + group_col["name"] + ": F(" + str(res["df_between"]) + ", " + str(res["df_within"]) + ") = " + str(rnd(res["f"], 4)) + ", p = " + str(rnd(res["p"], 4)) + ", η² = " + str(rnd(res["eta_squared"], 4)) + ".",
                [
                    stat("f", "F statistic", res["f"]),
                    stat("df_between", "df between", res["df_between"]),
                    stat("df_within", "df within", res["df_within"]),
                    stat("p", "p-value", res["p"]),
                    stat("eta_squared", "Eta squared (η²)", res["eta_squared"]),
                ],
                [
                    {
                        "id": "anova_table",
                        "title": "ANOVA table",
                        "columns": ["Source", "SS", "df", "MS", "F", "p"],
                        "rows": [
                            ["Between groups", rnd(res["ss_between"]), res["df_between"], rnd(res["ms_between"]), rnd(res["f"]), rnd(res["p"], 12)],
                            ["Within groups", rnd(res["ss_within"]), res["df_within"], rnd(res["ms_within"]), None, None],
                        ],
                    },
                    {
                        "id": "group_summary",
                        "title": "Group summary",
                        "columns": ["Group", "N", "Mean", "SD", "Median"],
                        "rows": [[g, len(vals), rnd(mean(vals)), rnd(sd(vals)), rnd(median(vals))] for g, vals in groups],
                    },
                ],
                [
                    assumption("homogeneity", "Homogeneity of variance", (lev[1] is None or lev[1] >= alpha) if lev else None, "Brown-Forsythe/Levene test." + ("" if not lev else " F=" + str(rnd(lev[0], 3)) + ", p=" + str(rnd(lev[1], 4)) + "."), lev[0] if lev else None, lev[1] if lev else None),
                    assumption("normality", "Approximate normality", None, "Inspect group distributions and residuals."),
                ],
            )
            return

        # Kruskal-Wallis
        all_values = [v for _, vals in groups for v in vals]
        n = len(all_values)
        ranks = rankdata(all_values)
        offset = 0
        rank_sums = []
        for _, vals in groups:
            rank_sums.append(sum(ranks[offset:offset + len(vals)]))
            offset += len(vals)
        tie = tie_correction(all_values)
        h = (12.0 / (n * (n + 1.0))) * sum((rs ** 2) / len(vals) for rs, (_, vals) in zip(rank_sums, groups)) - 3.0 * (n + 1.0)
        if tie > 0 and n > 1:
            h /= (1.0 - tie / (n ** 3 - n))
        df = len(groups) - 1
        p_val = chi2_p_value(h, df)
        epsilon = (h - len(groups) + 1.0) / max(1e-15, n - len(groups)) if n > len(groups) else None
        emit(
            "Kruskal-Wallis H test of " + outcome_col["name"] + " across " + group_col["name"] + ": H(" + str(df) + ") = " + str(rnd(h, 4)) + ", p = " + str(rnd(p_val, 4)) + ".",
            [
                stat("h", "Kruskal-Wallis H", h),
                stat("df", "Degrees of freedom", df),
                stat("p", "p-value", p_val),
                stat("epsilon_squared", "Epsilon squared", epsilon),
            ],
            [
                {
                    "id": "group_summary",
                    "title": "Group summary",
                    "columns": ["Group", "N", "Median", "Mean rank"],
                    "rows": [[g, len(vals), rnd(median(vals)), rnd(rs / len(vals))] for (g, vals), rs in zip(groups, rank_sums)],
                }
            ],
            [assumption("independence", "Independent observations", None, "Groups must come from independent samples.")],
        )
        return

    if TECHNIQUE in ("paired-t", "wilcoxon"):
        outcome_col = next(c for c in COLUMNS if c["role"] == "outcome")
        paired_col = next(c for c in COLUMNS if c["role"] == "group")
        oi = col_index(outcome_col["name"])
        pi = col_index(paired_col["name"])
        pairs = [r for r in (parse_numeric_row(row, [oi, pi]) for row in MATRIX) if r is not None]
        if len(pairs) < 3:
            raise ValueError("Paired tests need at least 3 complete pairs.")
        xs = [p[0] for p in pairs]
        ys = [p[1] for p in pairs]
        diffs = [x - y for x, y in zip(xs, ys)]
        n = len(diffs)
        if TECHNIQUE == "paired-t":
            md = mean(diffs)
            sdd = sd(diffs)
            se = sdd / math.sqrt(n) if sdd is not None else None
            t = md / se if se and se > 0 else None
            df = n - 1
            p_val = t_two_sided_p(t, df) if t is not None else None
            tc = t_critical(alpha, df)
            ci_low = md - tc * se if se is not None else None
            ci_high = md + tc * se if se is not None else None
            emit(
                "Paired t-test (" + outcome_col["name"] + " − " + paired_col["name"] + "): t(" + str(df) + ") = " + str(rnd(t, 4)) + ", p = " + str(rnd(p_val, 4)) + ", mean difference = " + str(rnd(md, 4)) + ".",
                [
                    stat("mean_diff", "Mean difference", md),
                    stat("sd_diff", "SD of differences", sdd),
                    stat("t", "Paired t", t),
                    stat("df", "Degrees of freedom", df),
                    stat("p", "Two-sided p-value", p_val),
                    stat("ci_low", str(100 * (1 - alpha)) + "% CI lower", ci_low),
                    stat("ci_high", str(100 * (1 - alpha)) + "% CI upper", ci_high),
                    stat("n_pairs", "Pairs (N)", n),
                ],
                [
                    {
                        "id": "paired_summary",
                        "title": "Paired summary",
                        "columns": ["Measurement", "N", "Mean", "SD", "Median"],
                        "rows": [
                            [outcome_col["name"], n, rnd(mean(xs)), rnd(sd(xs)), rnd(median(xs))],
                            [paired_col["name"], n, rnd(mean(ys)), rnd(sd(ys)), rnd(median(ys))],
                        ],
                    }
                ],
                [assumption("differences", "Normality of differences", None, "Paired t-test assumes approximately normal difference scores; inspect with small N.")],
            )
            return
        nonzero = [(i, d) for i, d in enumerate(diffs) if d != 0]
        if not nonzero:
            raise ValueError("Wilcoxon signed-rank test needs at least one non-zero difference.")
        abs_values = [abs(d) for _, d in nonzero]
        ranks = rankdata(abs_values)
        w_pos = sum(r for (_, d), r in zip(nonzero, ranks) if d > 0)
        w_neg = sum(r for (_, d), r in zip(nonzero, ranks) if d < 0)
        n_eff = len(nonzero)
        mu = n_eff * (n_eff + 1) / 4.0
        tie = tie_correction(abs_values)
        var = n_eff * (n_eff + 1) * (2 * n_eff + 1) / 24.0 - tie / 48.0 if n_eff > 1 else 0
        if var > 0:
            z = (w_pos - mu) / math.sqrt(var)
            p_val = 2.0 * (1.0 - norm_cdf(abs(z)))
        else:
            z = None
            p_val = None
        emit(
            "Wilcoxon signed-rank test (" + outcome_col["name"] + " vs " + paired_col["name"] + "): W+ = " + str(rnd(w_pos, 2)) + ", p = " + str(rnd(p_val, 4)) + ".",
            [
                stat("w_pos", "W+ (positive ranks)", w_pos),
                stat("w_neg", "W− (negative ranks)", w_neg),
                stat("z", "Normal approximation z", z),
                stat("p", "Two-sided p-value", p_val),
                stat("n_nonzero", "Non-zero pairs", n_eff),
                stat("median_diff", "Median difference", median(diffs)),
            ],
            [
                {
                    "id": "paired_summary",
                    "title": "Paired summary",
                    "columns": ["Measurement", "N", "Median"],
                    "rows": [[outcome_col["name"], n, rnd(median(xs))], [paired_col["name"], n, rnd(median(ys))]],
                }
            ],
            [assumption("symmetry", "Symmetric differences", None, "The signed-rank test assumes roughly symmetric non-zero differences.")],
        )
        return

    if TECHNIQUE == "chi-square":
        cols = [c for c in COLUMNS if c["role"] == "variable"]
        if len(cols) != 2:
            raise ValueError("Chi-square needs exactly two categorical variables.")
        i1, i2 = col_index(cols[0]["name"]), col_index(cols[1]["name"])
        usable = []
        for row in MATRIX:
            a = str(row[i1]).strip() if row[i1] is not None else ""
            b = str(row[i2]).strip() if row[i2] is not None else ""
            if a != "" and b != "":
                usable.append((a, b))
        if len(usable) < 4:
            raise ValueError("Chi-square needs at least 4 complete rows.")
        cat1 = sorted({a for a, _ in usable})
        cat2 = sorted({b for _, b in usable})
        if len(cat1) < 2 or len(cat2) < 2:
            raise ValueError("Chi-square needs at least two categories in each variable.")
        table = {a: {b: 0 for b in cat2} for a in cat1}
        for a, b in usable:
            table[a][b] += 1
        row_totals = {a: sum(table[a][b] for b in cat2) for a in cat1}
        col_totals = {b: sum(table[a][b] for a in cat1) for b in cat2}
        total = len(usable)
        chi2 = 0.0
        expected_small = 0
        cells = len(cat1) * len(cat2)
        for a in cat1:
            for b in cat2:
                exp = row_totals[a] * col_totals[b] / total
                if exp < 5:
                    expected_small += 1
                if exp > 0:
                    chi2 += (table[a][b] - exp) ** 2 / exp
        df = (len(cat1) - 1) * (len(cat2) - 1)
        p_val = chi2_p_value(chi2, df)
        min_dim = min(len(cat1), len(cat2)) - 1
        cramers_v = math.sqrt(chi2 / (total * min_dim)) if total * min_dim > 0 else None
        emit(
            "Chi-square test of independence between " + cols[0]["name"] + " and " + cols[1]["name"] + ": χ²(" + str(df) + ") = " + str(rnd(chi2, 4)) + ", p = " + str(rnd(p_val, 4)) + ".",
            [
                stat("chi2", "Chi-square (χ²)", chi2),
                stat("df", "Degrees of freedom", df),
                stat("p", "p-value", p_val),
                stat("n", "Complete cases (N)", total),
                stat("cramers_v", "Cramer's V", cramers_v),
            ],
            [
                {
                    "id": "contingency",
                    "title": "Observed counts: " + cols[0]["name"] + " × " + cols[1]["name"],
                    "columns": [cols[0]["name"] + " × " + cols[1]["name"]] + cat2 + ["Total"],
                    "rows": [[a] + [table[a][b] for b in cat2] + [row_totals[a]] for a in cat1],
                }
            ],
            [
                assumption(
                    "expected_counts",
                    "Expected counts ≥ 5",
                    expected_small == 0,
                    str(expected_small) + " of " + str(cells) + " cells have expected count < 5." + (" Consider collapsing sparse categories or Fisher's exact test." if expected_small > 0 else ""),
                )
            ],
        )
        return

    if TECHNIQUE == "linear-regression":
        outcome_col = next(c for c in COLUMNS if c["role"] == "outcome")
        pred_cols = [c for c in COLUMNS if c["role"] == "predictor"]
        if not pred_cols:
            raise ValueError("Linear regression needs at least one predictor.")
        indexes = [col_index(outcome_col["name"])] + [col_index(c["name"]) for c in pred_cols]
        complete = [r for r in (parse_numeric_row(row, indexes) for row in MATRIX) if r is not None]
        n = len(complete)
        p = len(indexes)  # intercept + predictors
        if n <= p:
            raise ValueError("Linear regression needs more complete rows than parameters (N=" + str(n) + ", parameters=" + str(p) + ").")
        y = [r[0] for r in complete]
        X = [[1.0] + r[1:] for r in complete]
        xtx = [[sum(X[i][a] * X[i][b] for i in range(n)) for b in range(p)] for a in range(p)]
        xty = [sum(X[i][a] * y[i] for i in range(n)) for a in range(p)]
        beta = solve_linear(xtx, xty)
        fitted = [sum(X[i][j] * beta[j] for j in range(p)) for i in range(n)]
        residuals = [y[i] - fitted[i] for i in range(n)]
        sse = sum(r * r for r in residuals)
        my = mean(y)
        sst = sum((v - my) ** 2 for v in y)
        ssr = sst - sse
        df_resid = n - p
        mse = sse / df_resid
        r2 = ssr / sst if sst > 0 else None
        adj_r2 = 1.0 - (1.0 - r2) * (n - 1) / df_resid if r2 is not None else None
        f_stat = (ssr / (p - 1)) / mse if mse > 0 and p > 1 else None
        f_p = f_p_value(f_stat, p - 1, df_resid) if f_stat is not None else None
        cov = invert_matrix(xtx)
        tc = t_critical(alpha, df_resid)
        coef_rows = []
        coef_stats = []
        for j in range(p):
            se = math.sqrt(max(0.0, mse * cov[j][j]))
            t = beta[j] / se if se > 0 else None
            pv = t_two_sided_p(t, df_resid) if t is not None else None
            name = "(Intercept)" if j == 0 else pred_cols[j - 1]["name"]
            coef_rows.append([name, rnd(beta[j]), rnd(se), rnd(t), rnd(pv, 12), rnd(beta[j] - tc * se), rnd(beta[j] + tc * se)])
            if j > 0:
                coef_stats.append(stat("beta_" + name, "Coefficient: " + name, beta[j]))
                coef_stats.append(stat("p_" + name, "p-value: " + name, pv))
        vif_rows = []
        if len(pred_cols) > 1:
            for j in range(1, p):
                yj = [r[j] for r in complete]
                Xj = [[1.0] + [r[k] for k in range(1, p) if k != j] for r in complete]
                q = len(Xj[0])
                a = [[sum(Xj[i][u] * Xj[i][v] for i in range(n)) for v in range(q)] for u in range(q)]
                b = [sum(Xj[i][u] * yj[i] for i in range(n)) for u in range(q)]
                bj = solve_linear(a, b)
                pred_j = [sum(Xj[i][u] * bj[u] for u in range(q)) for i in range(n)]
                sse_j = sum((yj[i] - pred_j[i]) ** 2 for i in range(n))
                sst_j = sum((v - mean(yj)) ** 2 for v in yj)
                r2_j = 1.0 - sse_j / sst_j if sst_j > 0 else 0.0
                vif = 1.0 / max(1e-12, 1.0 - r2_j)
                vif_rows.append([pred_cols[j - 1]["name"], rnd(vif)])
        else:
            vif_rows.append([pred_cols[0]["name"], 1.0])
        dw_den = sse
        dw = sum((residuals[i] - residuals[i - 1]) ** 2 for i in range(1, n)) / dw_den if dw_den > 0 else None
        max_vif = max((row[1] for row in vif_rows), default=1.0)
        stats = [
            stat("r2", "R²", r2),
            stat("adj_r2", "Adjusted R²", adj_r2),
            stat("f", "F statistic", f_stat),
            stat("p", "Model p-value", f_p),
            stat("rmse", "RMSE", math.sqrt(mse)),
            stat("n", "Complete cases (N)", n),
            stat("df_resid", "Residual df", df_resid),
            stat("durbin_watson", "Durbin-Watson", dw),
        ] + coef_stats
        emit(
            "OLS regression predicting " + outcome_col["name"] + " from " + ", ".join(c["name"] for c in pred_cols) + ": R² = " + str(rnd(r2, 4)) + ", F(" + str(p - 1) + ", " + str(df_resid) + ") = " + str(rnd(f_stat, 4)) + ", p = " + str(rnd(f_p, 4)) + ".",
            stats,
            [
                {
                    "id": "coefficients",
                    "title": "Regression coefficients",
                    "columns": ["Term", "Estimate", "Std. Error", "t", "p", "CI lower", "CI upper"],
                    "rows": coef_rows,
                },
                {
                    "id": "model_summary",
                    "title": "Model summary",
                    "columns": ["N", "R²", "Adjusted R²", "F", "p", "RMSE", "Durbin-Watson"],
                    "rows": [[n, rnd(r2), rnd(adj_r2), rnd(f_stat), rnd(f_p, 12), rnd(math.sqrt(mse)), rnd(dw)]],
                },
                {
                    "id": "vif",
                    "title": "Multicollinearity (VIF)",
                    "columns": ["Predictor", "VIF"],
                    "rows": vif_rows,
                },
            ],
            [
                assumption("sample_size", "Sample size", n >= p + 2, str(n) + " complete cases for " + str(p) + " parameters."),
                assumption("multicollinearity", "Low multicollinearity", max_vif < 5, "Maximum VIF = " + str(rnd(max_vif, 3)) + " (values ≥ 5 are a concern).", max_vif),
                assumption("normality", "Residual normality", None, "Inspect residual QQ/plot; OLS inference assumes approximately normal residuals."),
                assumption("homoscedasticity", "Constant variance", None, "Inspect residual vs fitted plot; Durbin-Watson = " + str(rnd(dw, 3)) + "."),
            ],
        )
        return

    raise ValueError("Unknown technique: " + str(TECHNIQUE))


if __name__ == "__main__":
    try:
        run()
    except Exception as exc:
        print(json.dumps({"scriptVersion": SCRIPT_VERSION, "error": str(exc)}))
        raise SystemExit(2)
`;
}

export interface ParsedAnalysisOutput {
  readonly result: AnalysisResultPayload;
  readonly assumptions: readonly AssumptionCheck[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse and validate the JSON a Phase 1 script prints. */
export function parseAnalysisOutput(stdout: string, technique: QuantitativeTechnique): ParsedAnalysisOutput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new Error('The Python worker did not return valid JSON.');
  }
  if (!isRecord(parsed)) throw new Error('The Python worker returned an unexpected payload.');
  if (typeof parsed.error === 'string') throw new Error(parsed.error);
  const rawResult = parsed.result;
  const rawAssumptions = parsed.assumptions;
  if (!isRecord(rawResult)) throw new Error('The Python worker returned no result.');
  if (!Array.isArray(rawAssumptions)) throw new Error('The Python worker returned no assumption checks.');

  const statistics = Array.isArray(rawResult.statistics)
    ? rawResult.statistics.filter(isRecord).map((s, idx) => ({
        id: typeof s.id === 'string' ? s.id : `stat_${idx + 1}`,
        label: typeof s.label === 'string' ? s.label : `Statistic ${idx + 1}`,
        value:
          typeof s.value === 'number' || typeof s.value === 'string' || s.value === null
            ? s.value
            : null,
        ...(typeof s.method === 'string' ? { method: s.method } : {}),
      }))
    : [];

  const tables = Array.isArray(rawResult.tables)
    ? rawResult.tables.filter(isRecord).map((t, idx) => ({
        id: typeof t.id === 'string' ? t.id : `table_${idx + 1}`,
        title: typeof t.title === 'string' ? t.title : `Table ${idx + 1}`,
        columns: Array.isArray(t.columns)
          ? t.columns.filter((c): c is string => typeof c === 'string')
          : [],
        rows: Array.isArray(t.rows)
          ? t.rows
              .filter(Array.isArray)
              .map((row) =>
                (row as unknown[]).map((cell) =>
                  typeof cell === 'number' || typeof cell === 'string' || cell === null ? cell : null,
                ),
              )
          : [],
      }))
    : [];

  const warnings = Array.isArray(rawResult.warnings)
    ? rawResult.warnings.filter((w): w is string => typeof w === 'string')
    : [];

  const assumptions: AssumptionCheck[] = rawAssumptions.filter(isRecord).map((a, idx) => ({
    id: typeof a.id === 'string' ? a.id : `assumption_${idx + 1}`,
    label: typeof a.label === 'string' ? a.label : `Assumption ${idx + 1}`,
    passed: typeof a.passed === 'boolean' ? a.passed : null,
    detail: typeof a.detail === 'string' ? a.detail : '',
    ...(typeof a.statistic === 'number' || a.statistic === null ? { statistic: a.statistic } : {}),
    ...(typeof a.pValue === 'number' || a.pValue === null ? { pValue: a.pValue } : {}),
  }));

  if (statistics.length === 0 && tables.length === 0) {
    throw new Error('The Python worker returned no statistics for this technique.');
  }

  return {
    result: {
      summary:
        typeof rawResult.summary === 'string'
          ? rawResult.summary
          : `${technique} finished.`,
      statistics,
      tables,
      warnings,
    },
    assumptions,
  };
}

/** Run the generated script through a runner and parse its output. */
export async function executeAnalysisScript(
  runner: import('./analysis-methods').AnalysisRunner,
  script: string,
  technique: QuantitativeTechnique,
): Promise<ParsedAnalysisOutput> {
  const raw: AnalysisRunnerResult = await runner.run({ script, inputJson: '{}', timeoutMs: 15_000 });
  return parseAnalysisOutput(raw.stdout, technique);
}
