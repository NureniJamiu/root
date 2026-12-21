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

export const ANALYSIS_SCRIPT_VERSION = 'root-python-phase2-1';
/** Kept for older records and tests that still refer to the Phase 1 name. */
export const PHASE1_SCRIPT_VERSION = ANALYSIS_SCRIPT_VERSION;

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
    meta: { ...metadata, scriptVersion: ANALYSIS_SCRIPT_VERSION },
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

SCRIPT_VERSION = ${JSON.stringify(ANALYSIS_SCRIPT_VERSION)}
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


def mat_mul(a, b):
    rows = len(a)
    inner = len(b)
    cols = len(b[0]) if inner > 0 else 0
    return [[sum(a[i][k] * b[k][j] for k in range(inner)) for j in range(cols)] for i in range(rows)]


def mat_vec(a, x):
    return [sum(a[i][j] * x[j] for j in range(len(x))) for i in range(len(a))]


def transpose(a):
    if not a:
        return []
    return [[a[i][j] for i in range(len(a))] for j in range(len(a[0]))]


def logdet(a):
    n = len(a)
    m = [list(row) for row in a]
    total = 0.0
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[pivot][col]) < 1e-14:
            raise ValueError("singular matrix")
        if pivot != col:
            m[col], m[pivot] = m[pivot], m[col]
        pv = m[col][col]
        if pv < 0:
            total += math.log(abs(pv))
        else:
            total += math.log(pv)
        for r in range(col + 1, n):
            factor = m[r][col] / pv
            if factor == 0:
                continue
            for j in range(col, n):
                m[r][j] -= factor * m[col][j]
    return total


def trace_product(a, b):
    # tr(a * b) for square matrices of the same size.
    n = len(a)
    return sum(a[i][k] * b[k][i] for i in range(n) for k in range(n))


def normal_two_sided_p(z):
    if z is None or not math.isfinite(z):
        return None
    return max(0.0, min(1.0, 2.0 * (1.0 - norm_cdf(abs(z)))))


def z_quantile(p):
    lo, hi = -10.0, 10.0
    for _ in range(120):
        mid = (lo + hi) / 2.0
        if norm_cdf(mid) < p:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def sigmoid(x):
    if x >= 0:
        z = math.exp(-x)
        return 1.0 / (1.0 + z)
    z = math.exp(x)
    return z / (1.0 + z)


def standardize(xs):
    m = mean(xs)
    s = sd(xs)
    if s is None or s <= 1e-12:
        raise ValueError("cannot standardize a constant column")
    return [(x - m) / s for x in xs]


def correlation_matrix(columns_data):
    p = len(columns_data)
    standardized = [standardize(c) for c in columns_data]
    n = len(standardized[0])
    r = [[1.0 if i == j else sum(standardized[i][k] * standardized[j][k] for k in range(n)) / (n - 1) for j in range(p)] for i in range(p)]
    return r


def ols_fit(y, x_columns, names):
    n = len(y)
    p = len(x_columns) + 1
    if n <= p:
        raise ValueError("not enough complete rows for the model (N=" + str(n) + ", parameters=" + str(p) + ")")
    X = [[1.0] + [col[i] for col in x_columns] for i in range(n)]
    xtx = [[sum(X[i][a] * X[i][b] for i in range(n)) for b in range(p)] for a in range(p)]
    xty = [sum(X[i][a] * y[i] for i in range(n)) for a in range(p)]
    beta = solve_linear(xtx, xty)
    fitted = [sum(X[i][j] * beta[j] for j in range(p)) for i in range(n)]
    resid = [y[i] - fitted[i] for i in range(n)]
    sse = sum(e * e for e in resid)
    my = mean(y)
    sst = sum((v - my) ** 2 for v in y)
    ssr = sst - sse
    df = n - p
    mse = sse / df
    r2 = ssr / sst if sst > 0 else None
    cov = [[mse * v for v in row] for row in invert_matrix(xtx)]
    tc = t_critical(0.05, df)
    rows = []
    stats_rows = []
    for j in range(p):
        se = math.sqrt(max(0.0, cov[j][j]))
        t = beta[j] / se if se > 0 else None
        pv = t_two_sided_p(t, df) if t is not None else None
        rows.append(["(Intercept)" if j == 0 else names[j - 1], rnd(beta[j]), rnd(se), rnd(t), rnd(pv, 12), rnd(beta[j] - tc * se), rnd(beta[j] + tc * se)])
        stats_rows.append({"beta": beta[j], "se": se, "t": t, "p": pv, "df": df, "r2": r2, "sse": sse, "mse": mse, "cov": cov, "beta_list": beta, "fitted": fitted, "resid": resid})
    return stats_rows


def vif_for_columns(columns_data, names):
    p = len(columns_data)
    out = []
    if p <= 1:
        return [[names[0], 1.0]] if p == 1 else out
    n = len(columns_data[0])
    for j in range(p):
        yj = columns_data[j]
        others = [columns_data[k] for k in range(p) if k != j]
        fit = ols_fit(yj, others, [names[k] for k in range(p) if k != j])
        r2 = fit[-1]["r2"] or 0.0
        out.append([names[j], rnd(1.0 / max(1e-12, 1.0 - r2))])
    return out


def factor_model_fit(r, loadings, factors_of_item):
    # Orthogonal factor model: diag Sigma = 1, off-diagonal lambda_i * lambda_j
    # only for items on the same factor. ULS loadings + ML fit indices.
    p = len(r)
    sigma = [[1.0 if i == j else 0.0 for j in range(p)] for i in range(p)]
    for i in range(p):
        for j in range(p):
            if i != j and factors_of_item[i] == factors_of_item[j]:
                sigma[i][j] = loadings[i] * loadings[j]
    inv_sigma = invert_matrix(sigma)
    f_ml = logdet(sigma) + trace_product(inv_sigma, r) - logdet(r) - p
    if f_ml < 0:
        f_ml = 0.0
    return sigma, f_ml


def fit_cfa_loadings(r, loadings, factors_of_item):
    p = len(r)
    lam = list(loadings)
    lr = 0.04
    for it in range(6000):
        grad = [0.0] * p
        for i in range(p):
            for j in range(i + 1, p):
                if factors_of_item[i] != factors_of_item[j]:
                    continue
                e = r[i][j] - lam[i] * lam[j]
                grad[i] += -2.0 * e * lam[j]
                grad[j] += -2.0 * e * lam[i]
        step = lr / (1.0 + it / 1500.0)
        for i in range(p):
            lam[i] = max(-0.999, min(0.999, lam[i] - step * grad[i]))
    return lam


def fit_indices(r, sigma, f_ml, n, p):
    dof = p * (p + 1) / 2.0 - 2.0 * p
    chi2 = max(0.0, (n - 1) * f_ml) if dof > 0 else None
    df0 = p * (p - 1) / 2.0
    chi2_0 = max(0.0, -(n - 1) * logdet(r))
    rmsr = math.sqrt(sum((r[i][j] - sigma[i][j]) ** 2 for i in range(p) for j in range(p) if i != j) / max(1, p * (p - 1)))
    if dof > 0 and chi2 is not None:
        cfi = 1.0 - max(chi2 - dof, 0.0) / max(chi2_0 - df0, chi2 - dof, 1e-12)
        tli = ((chi2_0 / df0) - (chi2 / dof)) / max((chi2_0 / df0) - 1.0, 1e-12)
        cfi = max(0.0, min(1.0, cfi))
        tli = max(0.0, min(1.0, tli))
        rmsea = math.sqrt(max(chi2 - dof, 0.0) / max(dof * (n - 1), 1e-12))
    else:
        cfi = tli = rmsea = None
    return {"df": dof, "chi2": chi2, "chi2_0": chi2_0, "df0": df0, "cfi": cfi, "tli": tli, "rmsea": rmsea, "srmr": rmsr}


def jacobi_eigen(matrix):
    n = len(matrix)
    a = [list(row) for row in matrix]
    v = [[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)]
    for _ in range(100 * n * n):
        p, q, mx = 0, 1, 0.0
        for i in range(n):
            for j in range(i + 1, n):
                if abs(a[i][j]) > mx:
                    mx = abs(a[i][j])
                    p, q = i, j
        if mx < 1e-12:
            break
        app, aqq, apq = a[p][p], a[q][q], a[p][q]
        theta = 0.5 * math.atan2(2.0 * apq, aqq - app)
        c, s = math.cos(theta), math.sin(theta)
        for i in range(n):
            if i != p and i != q:
                aip, aiq = a[i][p], a[i][q]
                a[i][p] = a[p][i] = c * aip - s * aiq
                a[i][q] = a[q][i] = s * aip + c * aiq
        a[p][p] = c * c * app - 2.0 * s * c * apq + s * s * aqq
        a[q][q] = s * s * app + 2.0 * s * c * apq + c * c * aqq
        a[p][q] = a[q][p] = 0.0
        for i in range(n):
            vip, viq = v[i][p], v[i][q]
            v[i][p] = c * vip - s * viq
            v[i][q] = s * vip + c * viq
    pairs = [(a[i][i], [v[r][i] for r in range(n)]) for i in range(n)]
    pairs.sort(key=lambda pr: pr[0], reverse=True)
    return [pr[0] for pr in pairs], [pr[1] for pr in pairs]


def varimax_loadings(loadings, max_iter=100, tol=1e-9):
    p = len(loadings)
    k = len(loadings[0]) if p else 0
    if k <= 1:
        return loadings
    h = [math.sqrt(max(1e-12, sum(loadings[i][j] ** 2 for j in range(k)))) for i in range(p)]
    a = [[loadings[i][j] / h[i] for j in range(k)] for i in range(p)]
    def objective(mat):
        total = 0.0
        for j in range(k):
            s2 = sum(mat[i][j] ** 2 for i in range(p))
            s4 = sum(mat[i][j] ** 4 for i in range(p))
            total += s4 - (s2 * s2) / p
        return total
    def rotate_pair(mat, j1, j2, phi):
        c = math.cos(phi)
        s = math.sin(phi)
        out = [list(row) for row in mat]
        for i in range(p):
            x = mat[i][j1]
            y = mat[i][j2]
            out[i][j1] = c * x + s * y
            out[i][j2] = -s * x + c * y
        return out
    for _ in range(60):
        improved = False
        for j1 in range(k):
            for j2 in range(j1 + 1, k):
                current = objective(a)
                best_phi = 0.0
                best_mat = a
                best_val = current
                steps = 24
                for step in range(-steps, steps + 1):
                    phi = (math.pi / 4.0) * step / steps
                    cand = rotate_pair(a, j1, j2, phi)
                    val = objective(cand)
                    if val > best_val + 1e-12:
                        best_val = val
                        best_phi = phi
                        best_mat = cand
                if best_phi != 0.0:
                    lo = best_phi - math.pi / (4.0 * steps)
                    hi = best_phi + math.pi / (4.0 * steps)
                    gr = (math.sqrt(5.0) - 1.0) / 2.0
                    c1 = hi - gr * (hi - lo)
                    c2 = lo + gr * (hi - lo)
                    f1 = objective(rotate_pair(a, j1, j2, c1))
                    f2 = objective(rotate_pair(a, j1, j2, c2))
                    for _ in range(40):
                        if f1 > f2:
                            hi, c2, f2 = c2, c1, f1
                            c1 = hi - gr * (hi - lo)
                            f1 = objective(rotate_pair(a, j1, j2, c1))
                        else:
                            lo, c1, f1 = c1, c2, f2
                            c2 = lo + gr * (hi - lo)
                            f2 = objective(rotate_pair(a, j1, j2, c2))
                    phi = (lo + hi) / 2.0
                    cand = rotate_pair(a, j1, j2, phi)
                    val = objective(cand)
                    if val > current + tol:
                        a = cand
                        improved = True
        if not improved:
            break
    return [[a[i][j] * h[i] for j in range(k)] for i in range(p)]

def fit_measurement_model(items, columns_data):
    r = correlation_matrix(columns_data)
    p = len(items)
    labels = [str(c.get("factor") or "F1") for c in items]
    init = []
    for i in range(p):
        peers = [r[i][j] for j in range(p) if j != i and labels[j] == labels[i]]
        avg = mean(peers) if peers else 0.0
        init.append(0.5 if avg >= 0 else -0.5)
    lam = fit_cfa_loadings(r, init, labels)
    for label in sorted(set(labels)):
        idxs = [i for i in range(p) if labels[i] == label]
        if sum(lam[i] for i in idxs) < 0:
            for i in idxs:
                lam[i] = -lam[i]
    sigma, f_ml = factor_model_fit(r, lam, labels)
    fits = fit_indices(r, sigma, f_ml, len(columns_data[0]), p)
    return r, labels, lam, sigma, f_ml, fits


def mixed_profile(loglam, y, X, clusters):
    lam = math.exp(loglam)
    n = len(y)
    p = len(X[0])
    xtvx = [[0.0] * p for _ in range(p)]
    xtvy = [0.0] * p
    logdet_v = 0.0
    for idxs in clusters:
        ng = len(idxs)
        c = lam / (1.0 + ng * lam)
        logdet_v += math.log(1.0 + ng * lam)
        sx = [[0.0] * p for _ in range(p)]
        sxy = [0.0] * p
        sy = 0.0
        for i in idxs:
            for a in range(p):
                sxy[a] += X[i][a] * y[i]
                for b in range(p):
                    sx[a][b] += X[i][a] * X[i][b]
            sy += y[i]
        sumx = [sum(X[i][a] for i in idxs) for a in range(p)]
        for a in range(p):
            xtvy[a] += sxy[a] - c * sumx[a] * sy
            for b in range(p):
                xtvx[a][b] += sx[a][b] - c * sumx[a] * sumx[b]
    beta = solve_linear(xtvx, xtvy)
    rss = 0.0
    for idxs in clusters:
        ng = len(idxs)
        c = lam / (1.0 + ng * lam)
        e_sum = 0.0
        e_sq = 0.0
        for i in idxs:
            e = y[i] - sum(X[i][a] * beta[a] for a in range(p))
            e_sum += e
            e_sq += e * e
        rss += e_sq - c * e_sum * e_sum
    sigma2 = max(rss / n, 1e-12)
    loglik = -0.5 * (n * (math.log(2.0 * math.pi) + 1.0 + math.log(sigma2)) + logdet_v)
    return {"beta": beta, "sigma2": sigma2, "loglik": loglik, "lam": lam, "xtvx": xtvx}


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

    if TECHNIQUE == "logistic-regression":
        outcome_col = next(c for c in COLUMNS if c["role"] == "outcome")
        pred_cols = [c for c in COLUMNS if c["role"] == "predictor"]
        out_idx = col_index(outcome_col["name"])
        pred_idxs = [col_index(c["name"]) for c in pred_cols]
        data = []
        for row in MATRIX:
            raw_y = str(row[out_idx]).strip() if row[out_idx] is not None else ""
            if raw_y == "":
                continue
            nums = []
            ok = True
            for idx in pred_idxs:
                raw = str(row[idx]).strip() if row[idx] is not None else ""
                try:
                    v = float(raw)
                    if not math.isfinite(v):
                        ok = False
                        break
                    nums.append(v)
                except ValueError:
                    ok = False
                    break
            if ok:
                data.append((raw_y, nums))
        n = len(data)
        if n < 8:
            raise ValueError("Logistic regression needs at least 8 complete rows.")
        raw_levels = sorted(set(d[0] for d in data))
        levels = raw_levels
        try:
            floats = [float(v) for v in raw_levels]
            levels = [v for _, v in sorted(zip(floats, raw_levels))]
        except ValueError:
            pass
        if len(levels) != 2:
            raise ValueError("Logistic regression needs a binary outcome with exactly two distinct values.")
        y = [0.0 if d[0] == levels[0] else 1.0 for d in data]
        X = [[1.0] + d[1] for d in data]
        p = len(X[0])
        beta = [0.0] * p
        converged = False
        probs = [0.5] * n
        for _ in range(80):
            lin = [sum(X[i][j] * beta[j] for j in range(p)) for i in range(n)]
            probs = [sigmoid(v) for v in lin]
            w = [max(probs[i] * (1.0 - probs[i]), 1e-9) for i in range(n)]
            grad = [sum(X[i][a] * (y[i] - probs[i]) for i in range(n)) for a in range(p)]
            hess = [[sum(X[i][a] * w[i] * X[i][b] for i in range(n)) for b in range(p)] for a in range(p)]
            step = solve_linear(hess, grad)
            biggest = max(abs(v) for v in step)
            scale = min(1.0, 2.0 / biggest) if biggest > 0 else 1.0
            beta = [beta[j] + scale * step[j] for j in range(p)]
            if biggest < 1e-9:
                converged = True
                break
        if not converged:
            max_beta = max(abs(v) for v in beta)
            if max_beta > 20:
                raise ValueError("Logistic regression did not converge; the outcome may be perfectly separated by a predictor.")
        lin = [sum(X[i][j] * beta[j] for j in range(p)) for i in range(n)]
        probs = [sigmoid(v) for v in lin]
        w = [max(probs[i] * (1.0 - probs[i]), 1e-9) for i in range(n)]
        hess = [[sum(X[i][a] * w[i] * X[i][b] for i in range(n)) for b in range(p)] for a in range(p)]
        cov = invert_matrix(hess)
        ll = sum(y[i] * math.log(max(probs[i], 1e-12)) + (1.0 - y[i]) * math.log(max(1.0 - probs[i], 1e-12)) for i in range(n))
        py = sum(y) / n
        ll0 = sum(y) * math.log(max(py, 1e-12)) + (n - sum(y)) * math.log(max(1.0 - py, 1e-12))
        mcf = 1.0 - ll / ll0 if ll0 < 0 else None
        cox = 1.0 - math.exp(2.0 * (ll0 - ll) / n) if ll0 < 0 else None
        nag = cox / (1.0 - math.exp(2.0 * ll0 / n)) if cox is not None and ll0 < 0 else None
        aic = -2.0 * ll + 2.0 * p
        bic = -2.0 * ll + p * math.log(n)
        correct = sum(1 for i in range(n) if (1.0 if probs[i] >= 0.5 else 0.0) == y[i])
        pred_cols_data = [[d[1][j] for d in data] for j in range(len(pred_cols))]
        vif_rows = vif_for_columns(pred_cols_data, [c["name"] for c in pred_cols])
        max_vif = max((row[1] for row in vif_rows), default=1.0)
        coef_rows = []
        for j in range(p):
            se = math.sqrt(max(0.0, cov[j][j]))
            z = beta[j] / se if se > 0 else None
            pv = normal_two_sided_p(z) if z is not None else None
            orv = math.exp(beta[j]) if abs(beta[j]) < 50 else None
            name = "(Intercept)" if j == 0 else pred_cols[j - 1]["name"]
            coef_rows.append([name, rnd(beta[j]), rnd(se), rnd(z), rnd(pv, 12), rnd(orv)])
        events = min(sum(y), n - sum(y))
        sep = any(abs(v) > 10 for row in coef_rows for v in [row[2] or 0])
        stats = [
            stat("n", "Complete cases (N)", n),
            stat("events", "Minority outcome count", int(events)),
            stat("mcfadden_r2", "McFadden pseudo-R²", mcf),
            stat("cox_snell_r2", "Cox-Snell R²", cox),
            stat("nagelkerke_r2", "Nagelkerke R²", nag),
            stat("aic", "AIC", aic),
            stat("bic", "BIC", bic),
            stat("accuracy", "Classification accuracy", correct / n),
            stat("ll", "Log-likelihood", ll),
        ]
        emit(
            "Logistic regression predicting " + outcome_col["name"] + " (" + levels[1] + " vs " + levels[0] + ") from " + ", ".join(c["name"] for c in pred_cols) + ": McFadden R² = " + str(rnd(mcf, 4)) + ", accuracy = " + str(rnd(correct / n, 3)) + ", N = " + str(n) + ".",
            stats,
            [
                {"id": "coefficients", "title": "Logistic regression coefficients", "columns": ["Term", "B", "Std. Error", "z", "p", "Odds ratio"], "rows": coef_rows},
                {"id": "model_summary", "title": "Model fit", "columns": ["N", "Log-likelihood", "AIC", "BIC", "McFadden R²", "Nagelkerke R²", "Accuracy"], "rows": [[n, rnd(ll), rnd(aic), rnd(bic), rnd(mcf), rnd(nag), rnd(correct / n)]]},
                {"id": "vif", "title": "Multicollinearity (VIF)", "columns": ["Predictor", "VIF"], "rows": vif_rows},
            ],
            [
                assumption("events_per_predictor", "Enough outcome events", events >= 10 * len(pred_cols), str(int(events)) + " minority outcomes for " + str(len(pred_cols)) + " predictors (10+ events per predictor is recommended).", events),
                assumption("multicollinearity", "Low multicollinearity", max_vif < 5, "Maximum VIF = " + str(rnd(max_vif, 3)) + " (values ≥ 5 are a concern).", max_vif),
                assumption("separation", "No complete separation", not sep, "No coefficient has an extreme standard error." if not sep else "A coefficient has an extreme standard error; a predictor may separate the outcome perfectly."),
                assumption("linearity", "Linearity of log-odds", None, "Inspect whether continuous predictors relate linearly to the log-odds of the outcome."),
            ],
        )
        return

    if TECHNIQUE == "ordinal-regression":
        outcome_col = next(c for c in COLUMNS if c["role"] == "outcome")
        pred_cols = [c for c in COLUMNS if c["role"] == "predictor"]
        out_idx = col_index(outcome_col["name"])
        pred_idxs = [col_index(c["name"]) for c in pred_cols]
        data = []
        for row in MATRIX:
            raw_y = str(row[out_idx]).strip() if row[out_idx] is not None else ""
            if raw_y == "":
                continue
            nums = []
            ok = True
            for idx in pred_idxs:
                raw = str(row[idx]).strip() if row[idx] is not None else ""
                try:
                    v = float(raw)
                    if not math.isfinite(v):
                        ok = False
                        break
                    nums.append(v)
                except ValueError:
                    ok = False
                    break
            if ok:
                data.append((raw_y, nums))
        n = len(data)
        raw_levels = sorted(set(d[0] for d in data))
        levels = raw_levels
        try:
            floats = [float(v) for v in raw_levels]
            levels = [v for _, v in sorted(zip(floats, raw_levels))]
        except ValueError:
            pass
        k_levels = len(levels)
        if k_levels < 3:
            raise ValueError("Ordinal regression needs an ordinal outcome with at least three distinct values.")
        index_of = {v: i for i, v in enumerate(levels)}
        y_cat = [index_of[d[0]] for d in data]
        Xraw = [[1.0] + d[1] for d in data]
        Xcov = [d[1] for d in data]
        q = len(pred_cols)
        counts = [y_cat.count(k) for k in range(k_levels)]
        theta0 = []
        cumulative = 0
        for k in range(k_levels - 1):
            cumulative += counts[k]
            prop = max(1e-6, min(1.0 - 1e-6, cumulative / n))
            theta0.append(math.log(prop / (1.0 - prop)))
        params0 = [0.0] * q + theta0
        def negll_ord(params):
            beta = params[:q]
            theta = params[q:]
            total = 0.0
            for i in range(n):
                xb = sum(beta[j] * Xcov[i][j] for j in range(q))
                y = y_cat[i]
                if y == 0:
                    prob = sigmoid(theta[0] - xb)
                elif y == k_levels - 1:
                    prob = sigmoid(xb - theta[k_levels - 2])
                else:
                    prob = sigmoid(theta[y] - xb) - sigmoid(theta[y - 1] - xb)
                if prob < 1e-12:
                    prob = 1e-12
                total += math.log(prob)
            return -total
        def numeric_gh(params):
            d = len(params)
            h = 1e-4
            f0 = negll_ord(params)
            grad = [0.0] * d
            hess = [[0.0] * d for _ in range(d)]
            for i in range(d):
                pp = list(params); pp[i] += h
                pm = list(params); pm[i] -= h
                fp = negll_ord(pp); fm = negll_ord(pm)
                grad[i] = (fp - fm) / (2.0 * h)
                hess[i][i] = (fp - 2.0 * f0 + fm) / (h * h)
            for i in range(d):
                for j in range(i + 1, d):
                    p1 = list(params); p1[i] += h; p1[j] += h
                    p2 = list(params); p2[i] += h; p2[j] -= h
                    p3 = list(params); p3[i] -= h; p3[j] += h
                    p4 = list(params); p4[i] -= h; p4[j] -= h
                    v = (negll_ord(p1) - negll_ord(p2) - negll_ord(p3) + negll_ord(p4)) / (4.0 * h * h)
                    hess[i][j] = hess[j][i] = v
            return grad, hess
        params = params0
        fcur = negll_ord(params)
        for _ in range(25):
            grad, hess = numeric_gh(params)
            try:
                step = solve_linear(hess, grad)
            except ValueError:
                break
            scale = 1.0
            moved = False
            for _ls in range(12):
                cand = [params[j] - scale * step[j] for j in range(len(params))]
                fc = negll_ord(cand)
                if math.isfinite(fc) and fc <= fcur + 1e-12:
                    params = cand
                    fcur = fc
                    moved = True
                    break
                scale *= 0.5
            if not moved or max(abs(scale * v) for v in step) < 1e-8:
                break
        grad, hess = numeric_gh(params)
        cov = invert_matrix(hess)
        beta = params[:q]
        theta = params[q:]
        ll = -fcur
        ll0 = sum(counts[k] * math.log(max(counts[k] / n, 1e-12)) for k in range(k_levels))
        mcf = 1.0 - ll / ll0 if ll0 < 0 else None
        npar = len(params)
        aic = -2.0 * ll + 2.0 * npar
        bic = -2.0 * ll + npar * math.log(n)
        coef_rows = []
        for j in range(q):
            se = math.sqrt(max(0.0, cov[j][j]))
            z = beta[j] / se if se > 0 else None
            pv = normal_two_sided_p(z) if z is not None else None
            orv = math.exp(beta[j]) if abs(beta[j]) < 50 else None
            coef_rows.append([pred_cols[j]["name"], rnd(beta[j]), rnd(se), rnd(z), rnd(pv, 12), rnd(orv)])
        threshold_rows = []
        for k in range(k_levels - 1):
            idx = q + k
            se = math.sqrt(max(0.0, cov[idx][idx]))
            threshold_rows.append(["≤ " + levels[k] + " vs > " + levels[k], rnd(theta[k]), rnd(se)])
        parallel_ok = all(theta[k] < theta[k + 1] for k in range(len(theta) - 1))
        pred_cols_data = [[d[1][j] for d in data] for j in range(q)]
        vif_rows = vif_for_columns(pred_cols_data, [c["name"] for c in pred_cols])
        max_vif = max((row[1] for row in vif_rows), default=1.0)
        stats = [
            stat("n", "Complete cases (N)", n),
            stat("levels", "Outcome categories", k_levels),
            stat("mcfadden_r2", "McFadden pseudo-R²", mcf),
            stat("aic", "AIC", aic),
            stat("bic", "BIC", bic),
            stat("ll", "Log-likelihood", ll),
        ]
        emit(
            "Ordinal logistic regression predicting " + outcome_col["name"] + " (" + str(k_levels) + " categories) from " + ", ".join(c["name"] for c in pred_cols) + ": McFadden R² = " + str(rnd(mcf, 4)) + ", N = " + str(n) + ".",
            stats,
            [
                {"id": "coefficients", "title": "Proportional odds coefficients", "columns": ["Term", "B", "Std. Error", "z", "p", "Odds ratio"], "rows": coef_rows},
                {"id": "thresholds", "title": "Threshold parameters", "columns": ["Cutpoint", "Estimate", "Std. Error"], "rows": threshold_rows},
                {"id": "model_summary", "title": "Model fit", "columns": ["N", "Log-likelihood", "AIC", "BIC", "McFadden R²"], "rows": [[n, rnd(ll), rnd(aic), rnd(bic), rnd(mcf)]]},
                {"id": "vif", "title": "Multicollinearity (VIF)", "columns": ["Predictor", "VIF"], "rows": vif_rows},
            ],
            [
                assumption("sample_size", "Sample size", n >= 10 * k_levels, str(n) + " cases for " + str(k_levels) + " outcome categories.", n),
                assumption("level_counts", "Adequate outcome categories", min(counts) >= 5, "Smallest outcome category has " + str(min(counts)) + " cases (5+ recommended).", min(counts)),
                assumption("multicollinearity", "Low multicollinearity", max_vif < 5, "Maximum VIF = " + str(rnd(max_vif, 3)) + " (values ≥ 5 are a concern).", max_vif),
                assumption("parallel_lines", "Ordered thresholds", parallel_ok, "Estimated thresholds are ordered." if parallel_ok else "Estimated thresholds are not strictly ordered; treat coefficients cautiously."),
                assumption("proportional_odds", "Proportional odds assumption", None, "The parallel-lines assumption is not automatically tested here; compare with a partial proportional odds model if slopes may differ across cutpoints."),
            ],
        )
        return

    if TECHNIQUE == "moderation":
        outcome_col = next(c for c in COLUMNS if c["role"] == "outcome")
        pred_col = next(c for c in COLUMNS if c["role"] == "predictor")
        mod_col = next(c for c in COLUMNS if c["role"] == "moderator")
        indexes = [col_index(outcome_col["name"]), col_index(pred_col["name"]), col_index(mod_col["name"])]
        complete = [r for r in (parse_numeric_row(row, indexes) for row in MATRIX) if r is not None]
        n = len(complete)
        if n < 12:
            raise ValueError("Moderation analysis needs at least 12 complete rows.")
        y = [r[0] for r in complete]
        x = [r[1] for r in complete]
        m = [r[2] for r in complete]
        mx = mean(x); mm = mean(m)
        xc = [v - mx for v in x]
        mc = [v - mm for v in m]
        inter = [xc[i] * mc[i] for i in range(n)]
        base_fit = ols_fit(y, [xc, mc], [pred_col["name"] + " (centred)", mod_col["name"] + " (centred)"])
        full_fit = ols_fit(y, [xc, mc, inter], [pred_col["name"] + " (centred)", mod_col["name"] + " (centred)", "Interaction"])
        r2_base = base_fit[-1]["r2"] or 0.0
        r2_full = full_fit[-1]["r2"] or 0.0
        dr2 = r2_full - r2_base
        df_resid = full_fit[-1]["df"]
        f_change = (dr2 / 1.0) / max((1.0 - r2_full) / df_resid, 1e-12)
        p_change = f_p_value(f_change, 1, df_resid)
        beta = full_fit[-1]["beta_list"]
        cov = full_fit[-1]["cov"]
        tc = t_critical(alpha, df_resid)
        coef_rows = []
        for j in range(len(beta)):
            se = math.sqrt(max(0.0, cov[j][j]))
            t = beta[j] / se if se > 0 else None
            pv = t_two_sided_p(t, df_resid) if t is not None else None
            name = "(Intercept)" if j == 0 else [pred_col["name"] + " (centred)", mod_col["name"] + " (centred)", "Interaction"][j - 1]
            coef_rows.append([name, rnd(beta[j]), rnd(se), rnd(t), rnd(pv, 12), rnd(beta[j] - tc * se), rnd(beta[j] + tc * se)])
        sdm = sd(m)
        slopes = []
        for label, val in [("-1 SD", mm - sdm), ("Mean", mm), ("+1 SD", mm + sdm)]:
            mc_val = val - mm
            slope = beta[1] + beta[3] * mc_val
            var_s = cov[1][1] + mc_val * mc_val * cov[3][3] + 2.0 * mc_val * cov[1][3]
            se_s = math.sqrt(max(0.0, var_s))
            t_s = slope / se_s if se_s > 0 else None
            p_s = t_two_sided_p(t_s, df_resid) if t_s is not None else None
            slopes.append([label + " (" + str(rnd(val, 3)) + ")", rnd(slope), rnd(se_s), rnd(t_s), rnd(p_s, 12)])
        vif_rows = vif_for_columns([xc, mc, inter], [pred_col["name"], mod_col["name"], "Interaction"])
        max_vif = max((row[1] for row in vif_rows), default=1.0)
        stats = [
            stat("n", "Complete cases (N)", n),
            stat("r2", "R² (full model)", r2_full),
            stat("r2_base", "R² (without interaction)", r2_base),
            stat("delta_r2", "ΔR² from interaction", dr2),
            stat("f_change", "F change", f_change),
            stat("p_change", "p (interaction)", p_change),
            stat("interaction_b", "Interaction coefficient", beta[3]),
        ]
        emit(
            "Moderation of " + pred_col["name"] + " → " + outcome_col["name"] + " by " + mod_col["name"] + ": interaction b = " + str(rnd(beta[3], 4)) + ", ΔR² = " + str(rnd(dr2, 4)) + ", p = " + str(rnd(p_change, 4)) + ".",
            stats,
            [
                {"id": "coefficients", "title": "Moderation regression coefficients", "columns": ["Term", "B", "Std. Error", "t", "p", "CI lower", "CI upper"], "rows": coef_rows},
                {"id": "simple_slopes", "title": "Simple slopes of " + pred_col["name"] + " at levels of " + mod_col["name"], "columns": ["Moderator value", "Slope", "Std. Error", "t", "p"], "rows": slopes},
                {"id": "model_summary", "title": "Model summary", "columns": ["N", "R² base", "R² full", "ΔR²", "F change", "p"], "rows": [[n, rnd(r2_base), rnd(r2_full), rnd(dr2), rnd(f_change), rnd(p_change, 12)]]},
                {"id": "vif", "title": "Multicollinearity (VIF)", "columns": ["Term", "VIF"], "rows": vif_rows},
            ],
            [
                assumption("sample_size", "Sample size", n >= 10 * 4, str(n) + " complete cases for 4 parameters (10 per parameter recommended).", n),
                assumption("multicollinearity", "Low multicollinearity", max_vif < 5, "Maximum VIF = " + str(rnd(max_vif, 3)) + " after mean-centring (values ≥ 5 are a concern).", max_vif),
                assumption("normality", "Residual normality", None, "Inspect residual plots; OLS inference assumes approximately normal residuals."),
                assumption("homoscedasticity", "Constant variance", None, "Inspect residuals against fitted values for constant spread."),
            ],
        )
        return

    if TECHNIQUE == "mediation":
        outcome_col = next(c for c in COLUMNS if c["role"] == "outcome")
        pred_col = next(c for c in COLUMNS if c["role"] == "predictor")
        med_col = next(c for c in COLUMNS if c["role"] == "mediator")
        indexes = [col_index(pred_col["name"]), col_index(med_col["name"]), col_index(outcome_col["name"])]
        complete = [r for r in (parse_numeric_row(row, indexes) for row in MATRIX) if r is not None]
        n = len(complete)
        if n < 10:
            raise ValueError("Mediation analysis needs at least 10 complete rows.")
        x = [r[0] for r in complete]
        m = [r[1] for r in complete]
        y = [r[2] for r in complete]
        a_fit = ols_fit(m, [x], [pred_col["name"]])
        b_fit = ols_fit(y, [x, m], [pred_col["name"], med_col["name"]])
        c_fit = ols_fit(y, [x], [pred_col["name"]])
        a = a_fit[1]["beta"]; sa = a_fit[1]["se"]
        b = b_fit[2]["beta"]; sb = b_fit[2]["se"]
        c_prime = b_fit[1]["beta"]; sc = b_fit[1]["se"]
        total = c_fit[1]["beta"]; st = c_fit[1]["se"]
        indirect = a * b
        sobel_se = math.sqrt(b * b * sa * sa + a * a * sb * sb)
        sobel_z = indirect / sobel_se if sobel_se > 0 else None
        sobel_p = normal_two_sided_p(sobel_z) if sobel_z is not None else None
        zc = z_quantile(1.0 - alpha / 2.0)
        sobel_lo = indirect - zc * sobel_se
        sobel_hi = indirect + zc * sobel_se
        prop_med = indirect / total if abs(total) > 1e-12 else None
        # Deterministic seeded bootstrap (fixed LCG seed) for the indirect effect.
        seed = 20261220
        def next_rand():
            nonlocal seed
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed / 2147483648.0
        boot = []
        for _ in range(500):
            idxs = [int(next_rand() * n) for _ in range(n)]
            xs = [x[i] for i in idxs]; ms = [m[i] for i in idxs]; ys = [y[i] for i in idxs]
            mxb = mean(xs); mmb = mean(ms); myb = mean(ys)
            sxx = sum((v - mxb) ** 2 for v in xs)
            if sxx <= 1e-12:
                continue
            a_b = sum((xs[i] - mxb) * (ms[i] - mmb) for i in range(n)) / sxx
            sxx2 = sxx
            sxm = sum((xs[i] - mxb) * (ms[i] - mmb) for i in range(n))
            smm = sum((v - mmb) ** 2 for v in ms)
            det = sxx2 * smm - sxm * sxm
            if abs(det) <= 1e-12:
                continue
            sxy = sum((xs[i] - mxb) * (ys[i] - myb) for i in range(n))
            smy = sum((ms[i] - mmb) * (ys[i] - myb) for i in range(n))
            b_b = (sxx2 * smy - sxm * sxy) / det
            boot.append(a_b * b_b)
        boot.sort()
        if len(boot) >= 20:
            lo_i = int(0.025 * (len(boot) - 1))
            hi_i = int(0.975 * (len(boot) - 1))
            boot_lo = boot[lo_i]; boot_hi = boot[hi_i]
            boot_valid = True
        else:
            boot_lo = boot_hi = None
            boot_valid = False
        path_rows = [
            ["a: " + pred_col["name"] + " → " + med_col["name"], rnd(a), rnd(sa), rnd(a / sa if sa > 0 else None), rnd(t_two_sided_p(a / sa if sa > 0 else None, a_fit[1]["df"]), 12)],
            ["b: " + med_col["name"] + " → " + outcome_col["name"] + " (controlling " + pred_col["name"] + ")", rnd(b), rnd(sb), rnd(b / sb if sb > 0 else None), rnd(t_two_sided_p(b / sb if sb > 0 else None, b_fit[2]["df"]), 12)],
            ["c′: direct " + pred_col["name"] + " → " + outcome_col["name"], rnd(c_prime), rnd(sc), rnd(c_prime / sc if sc > 0 else None), rnd(t_two_sided_p(c_prime / sc if sc > 0 else None, b_fit[1]["df"]), 12)],
            ["c: total " + pred_col["name"] + " → " + outcome_col["name"], rnd(total), rnd(st), rnd(total / st if st > 0 else None), rnd(t_two_sided_p(total / st if st > 0 else None, c_fit[1]["df"]), 12)],
        ]
        stats = [
            stat("n", "Complete cases (N)", n),
            stat("indirect", "Indirect effect (a × b)", indirect),
            stat("direct", "Direct effect (c′)", c_prime),
            stat("total", "Total effect (c)", total),
            stat("sobel_z", "Sobel z", sobel_z),
            stat("sobel_p", "Sobel p", sobel_p),
            stat("bootstrap_ci_low", "Bootstrap 95% CI lower", boot_lo),
            stat("bootstrap_ci_high", "Bootstrap 95% CI upper", boot_hi),
            stat("proportion_mediated", "Proportion mediated", prop_med),
        ]
        emit(
            "Simple mediation " + pred_col["name"] + " → " + med_col["name"] + " → " + outcome_col["name"] + ": indirect effect = " + str(rnd(indirect, 4)) + " (Sobel p = " + str(rnd(sobel_p, 4)) + "), direct effect = " + str(rnd(c_prime, 4)) + ".",
            stats,
            [
                {"id": "paths", "title": "Mediation paths", "columns": ["Path", "Estimate", "Std. Error", "t", "p"], "rows": path_rows},
                {"id": "effects", "title": "Effect decomposition", "columns": ["Effect", "Estimate", "95% CI lower", "95% CI upper"], "rows": [
                    ["Indirect (Sobel)", rnd(indirect), rnd(sobel_lo), rnd(sobel_hi)],
                    ["Indirect (bootstrap percentile)", rnd(indirect), rnd(boot_lo), rnd(boot_hi)],
                    ["Direct", rnd(c_prime), None, None],
                    ["Total", rnd(total), None, None],
                ]},
            ],
            [
                assumption("sample_size", "Sample size", n >= 20, str(n) + " complete cases (20+ recommended for mediation).", n),
                assumption("sobel_significance", "Indirect effect supported (Sobel)", sobel_p is not None and sobel_p < alpha, "Sobel z = " + str(rnd(sobel_z, 3)) + ", p = " + str(rnd(sobel_p, 4)) + ".", sobel_z, sobel_p),
                assumption("bootstrap_available", "Bootstrap CI available", boot_valid, str(len(boot)) + " valid seeded bootstrap resamples (seed 20261220)." if boot_valid else "Too few valid bootstrap resamples."),
                assumption("causal_assumptions", "Temporal ordering & no unmeasured confounding", None, "Mediation assumes the mediator follows the predictor, the outcome follows the mediator, and no unmeasured confounders."),
                assumption("residual_normality", "Approximate residual normality", None, "Inspect residuals of the mediator and outcome models; inference assumes approximately normal residuals."),
            ],
        )
        return

    if TECHNIQUE == "efa":
        items = [c for c in COLUMNS if c["role"] == "item"]
        if len(items) < 3:
            raise ValueError("EFA needs at least three item columns.")
        names = [c["name"] for c in items]
        indexes = [col_index(name) for name in names]
        complete = [r for r in (parse_numeric_row(row, indexes) for row in MATRIX) if r is not None]
        n = len(complete)
        p = len(items)
        if n < 20:
            raise ValueError("EFA needs at least 20 complete rows.")
        columns_data = [[r[j] for r in complete] for j in range(p)]
        rmat = correlation_matrix(columns_data)
        inv_r = invert_matrix(rmat)
        partial_sum = 0.0
        r_sum = 0.0
        for i in range(p):
            for j in range(p):
                if i == j:
                    continue
                r_sum += rmat[i][j] ** 2
                partial = -inv_r[i][j] / math.sqrt(max(inv_r[i][i] * inv_r[j][j], 1e-12))
                partial_sum += partial ** 2
        kmo = r_sum / (r_sum + partial_sum) if (r_sum + partial_sum) > 0 else None
        det_r = logdet(rmat)
        bart_chi = -(n - 1.0 - (2.0 * p + 5.0) / 6.0) * det_r
        bart_df = p * (p - 1) / 2
        bart_p = chi2_p_value(bart_chi, bart_df)
        evals, evecs = jacobi_eigen(rmat)
        if OPTIONS.get("factors") is not None:
            k = int(OPTIONS["factors"])
        else:
            k = sum(1 for v in evals if v > 1.0)
            if k < 1:
                k = 1
        if k > p:
            k = p
        if k < 1:
            raise ValueError("Could not extract any factor from the correlation matrix.")
        loadings = [[evecs[j][i] * math.sqrt(max(evals[j], 0.0)) for j in range(k)] for i in range(p)]
        rotated = varimax_loadings(loadings)
        total_var = sum(evals)
        eigen_rows = []
        cumulative = 0.0
        for j in range(p):
            pct = 100.0 * evals[j] / total_var if total_var > 0 else 0.0
            cumulative += pct
            eigen_rows.append(["Factor " + str(j + 1), rnd(evals[j]), rnd(pct), rnd(cumulative)])
        loading_rows = []
        for i in range(p):
            comm = sum(rotated[i][j] ** 2 for j in range(k))
            loading_rows.append([names[i]] + [rnd(rotated[i][j], 4) for j in range(k)] + [rnd(comm, 4)])
        cross = sum(1 for i in range(p) if sum(1 for j in range(k) if abs(rotated[i][j]) >= 0.4) > 1)
        explained = 100.0 * sum(evals[:k]) / total_var if total_var > 0 else 0.0
        stats = [
            stat("n", "Complete cases (N)", n),
            stat("items", "Items", p),
            stat("factors", "Factors extracted", k),
            stat("variance_explained", "% variance explained", explained),
            stat("kmo", "KMO sampling adequacy", kmo),
            stat("bartlett_chi2", "Bartlett χ²", bart_chi),
            stat("bartlett_df", "Bartlett df", bart_df),
            stat("bartlett_p", "Bartlett p", bart_p),
        ]
        emit(
            "EFA on " + str(p) + " items (N = " + str(n) + ") extracted " + str(k) + " factor" + ("" if k == 1 else "s") + " explaining " + str(rnd(explained, 2)) + "% of variance; KMO = " + str(rnd(kmo, 3)) + ", Bartlett p = " + str(rnd(bart_p, 4)) + ".",
            stats,
            [
                {"id": "eigenvalues", "title": "Eigenvalues and variance explained", "columns": ["Component", "Eigenvalue", "% variance", "Cumulative %"], "rows": eigen_rows},
                {"id": "loadings", "title": "Varimax-rotated factor loadings", "columns": ["Item"] + ["F" + str(j + 1) for j in range(k)] + ["Communality"], "rows": loading_rows},
            ],
            [
                assumption("sample_size", "Sample size", n >= max(30, 5 * p), str(n) + " complete cases for " + str(p) + " items (at least 30 or 5 per item recommended).", n),
                assumption("kmo", "Sampling adequacy (KMO ≥ .60)", kmo is not None and kmo >= 0.6, "KMO = " + str(rnd(kmo, 3)) + ".", kmo),
                assumption("bartlett", "Bartlett sphericity p < .05", bart_p is not None and bart_p < 0.05, "χ²(" + str(bart_df) + ") = " + str(rnd(bart_chi, 3)) + ", p = " + str(rnd(bart_p, 4)) + ".", bart_chi, bart_p),
                assumption("cross_loadings", "Simple factor structure", cross == 0, str(cross) + " item(s) load ≥ .40 on more than one factor."),
            ],
            ["Items with cross-loadings ≥ .40 should be reviewed." ] if cross > 0 else None,
        )
        return

    if TECHNIQUE == "cfa":
        items = [c for c in COLUMNS if c["role"] == "item"]
        names = [c["name"] for c in items]
        indexes = [col_index(name) for name in names]
        complete = [r for r in (parse_numeric_row(row, indexes) for row in MATRIX) if r is not None]
        n = len(complete)
        p = len(items)
        if n < 20:
            raise ValueError("CFA needs at least 20 complete rows.")
        columns_data = [[r[j] for r in complete] for j in range(p)]
        rmat, labels, lam, sigma, f_ml, fits = fit_measurement_model(items, columns_data)
        load_rows = []
        for i in range(p):
            uniq = max(0.0, 1.0 - lam[i] * lam[i])
            load_rows.append([names[i], labels[i], rnd(lam[i], 4), rnd(uniq, 4)])
        factor_rows = []
        for label in sorted(set(labels)):
            idxs = [i for i in range(p) if labels[i] == label]
            sum_l = sum(lam[i] for i in idxs)
            sum_l2 = sum(lam[i] ** 2 for i in idxs)
            sum_err = sum(max(0.0, 1.0 - lam[i] ** 2) for i in idxs)
            av = sum_l2 / max(len(idxs), 1)
            omega = (sum_l ** 2) / max((sum_l ** 2) + sum_err, 1e-12)
            factor_rows.append([label, len(idxs), rnd(av, 4), rnd(omega, 4)])
        fit_rows = [[n, rnd(fits["chi2"], 4), rnd(fits["df"], 3), rnd(fits["cfi"], 4), rnd(fits["tli"], 4), rnd(fits["rmsea"], 4), rnd(fits["srmr"], 4)]]
        min_loading = min(abs(v) for v in lam)
        fit_ok = (fits["cfi"] is not None and fits["cfi"] >= 0.90 and fits["tli"] is not None and fits["tli"] >= 0.90 and fits["rmsea"] is not None and fits["rmsea"] <= 0.08 and fits["srmr"] <= 0.08)
        stats = [
            stat("n", "Complete cases (N)", n),
            stat("items", "Items", p),
            stat("factors", "Factors", len(set(labels))),
            stat("chi2", "Model χ²", fits["chi2"]),
            stat("df", "df", fits["df"]),
            stat("cfi", "CFI", fits["cfi"]),
            stat("tli", "TLI", fits["tli"]),
            stat("rmsea", "RMSEA", fits["rmsea"]),
            stat("srmr", "SRMR", fits["srmr"]),
        ]
        emit(
            "CFA with " + str(len(set(labels))) + " factor" + ("" if len(set(labels)) == 1 else "s") + " over " + str(p) + " items (N = " + str(n) + "): CFI = " + str(rnd(fits["cfi"], 3)) + ", RMSEA = " + str(rnd(fits["rmsea"], 3)) + ", SRMR = " + str(rnd(fits["srmr"], 3)) + ".",
            stats,
            [
                {"id": "loadings", "title": "Standardized factor loadings", "columns": ["Item", "Factor", "Loading", "Uniqueness"], "rows": load_rows},
                {"id": "reliability", "title": "Factor reliability", "columns": ["Factor", "Items", "AVE", "Composite reliability (ω)"], "rows": factor_rows},
                {"id": "fit", "title": "Model fit", "columns": ["N", "χ²", "df", "CFI", "TLI", "RMSEA", "SRMR"], "rows": fit_rows},
            ],
            [
                assumption("sample_size", "Sample size", n >= max(30, 5 * p), str(n) + " complete cases for " + str(p) + " items (30+ or 5 per item recommended).", n),
                assumption("loadings", "Standardized loadings ≥ .40", min_loading >= 0.4, "Smallest absolute standardized loading = " + str(rnd(min_loading, 3)) + ".", min_loading),
                assumption("model_fit", "Good model fit (CFI/TLI ≥ .90, RMSEA/SRMR ≤ .08)", fit_ok, "CFI = " + str(rnd(fits["cfi"], 3)) + ", TLI = " + str(rnd(fits["tli"], 3)) + ", RMSEA = " + str(rnd(fits["rmsea"], 3)) + ", SRMR = " + str(rnd(fits["srmr"], 3)) + "."),
                assumption("estimator", "Estimator note", None, "Standardized loadings are estimated by ULS; fit indices use the ML discrepancy on the implied covariance matrix."),
            ],
        )
        return

    if TECHNIQUE == "sem":
        out_cols = [c for c in COLUMNS if c["role"] == "outcome"]
        pred_cols = [c for c in COLUMNS if c["role"] == "predictor"]
        items = out_cols + pred_cols
        names = [c["name"] for c in items]
        indexes = [col_index(name) for name in names]
        complete = [r for r in (parse_numeric_row(row, indexes) for row in MATRIX) if r is not None]
        n = len(complete)
        p = len(items)
        if n < 20:
            raise ValueError("SEM needs at least 20 complete rows.")
        columns_data = [[r[j] for r in complete] for j in range(p)]
        rmat, labels, lam, sigma, f_ml, fits = fit_measurement_model(items, columns_data)
        outcome_label = labels[0]
        pred_labels = []
        for label in labels[len(out_cols):]:
            if label not in pred_labels:
                pred_labels.append(label)
        standardized = [standardize(col) for col in columns_data]
        def factor_score(label):
            idxs = [i for i in range(p) if labels[i] == label]
            sumsq = sum(lam[i] ** 2 for i in idxs)
            if sumsq <= 1e-12:
                raise ValueError("Factor " + label + " has no reliable loading weight.")
            return [sum(lam[i] * standardized[i][k] for i in idxs) / sumsq for k in range(n)]
        y_score = standardize(factor_score(outcome_label))
        x_scores = [standardize(factor_score(label)) for label in pred_labels]
        fit = ols_fit(y_score, x_scores, pred_labels)
        beta = fit[-1]["beta_list"]
        cov = fit[-1]["cov"]
        df_resid = fit[-1]["df"]
        tc = t_critical(alpha, df_resid)
        path_rows = []
        for j in range(len(beta)):
            se = math.sqrt(max(0.0, cov[j][j]))
            t = beta[j] / se if se > 0 else None
            pv = t_two_sided_p(t, df_resid) if t is not None else None
            name = "(Intercept)" if j == 0 else pred_labels[j - 1] + " → " + outcome_label
            path_rows.append([name, rnd(beta[j]), rnd(se), rnd(t), rnd(pv, 12), rnd(beta[j] - tc * se), rnd(beta[j] + tc * se)])
        load_rows = [[names[i], labels[i], rnd(lam[i], 4), rnd(max(0.0, 1.0 - lam[i] * lam[i]), 4)] for i in range(p)]
        fit_rows = [[n, rnd(fits["chi2"], 4), rnd(fits["df"], 3), rnd(fits["cfi"], 4), rnd(fits["tli"], 4), rnd(fits["rmsea"], 4), rnd(fits["srmr"], 4)]]
        fit_ok = (fits["cfi"] is not None and fits["cfi"] >= 0.90 and fits["tli"] is not None and fits["tli"] >= 0.90 and fits["rmsea"] is not None and fits["rmsea"] <= 0.08 and fits["srmr"] <= 0.08)
        stats = [
            stat("n", "Complete cases (N)", n),
            stat("r2", "Structural R²", fit[-1]["r2"]),
            stat("chi2", "Measurement model χ²", fits["chi2"]),
            stat("df", "Measurement model df", fits["df"]),
            stat("cfi", "CFI", fits["cfi"]),
            stat("tli", "TLI", fits["tli"]),
            stat("rmsea", "RMSEA", fits["rmsea"]),
            stat("srmr", "SRMR", fits["srmr"]),
            stat("outcome_factor", "Outcome latent factor", outcome_label),
        ]
        emit(
            "Two-stage SEM predicting " + outcome_label + " from " + ", ".join(pred_labels) + " (N = " + str(n) + "): structural R² = " + str(rnd(fit[-1]["r2"], 4)) + ", measurement CFI = " + str(rnd(fits["cfi"], 3)) + ", RMSEA = " + str(rnd(fits["rmsea"], 3)) + ".",
            stats,
            [
                {"id": "structural_paths", "title": "Standardized structural paths", "columns": ["Path", "β", "Std. Error", "t", "p", "CI lower", "CI upper"], "rows": path_rows},
                {"id": "loadings", "title": "Measurement model loadings", "columns": ["Item", "Factor", "Standardized loading", "Uniqueness"], "rows": load_rows},
                {"id": "fit", "title": "Measurement model fit", "columns": ["N", "χ²", "df", "CFI", "TLI", "RMSEA", "SRMR"], "rows": fit_rows},
            ],
            [
                assumption("sample_size", "Sample size", n >= max(40, 5 * p), str(n) + " complete cases for " + str(p) + " indicators.", n),
                assumption("measurement_fit", "Good measurement fit", fit_ok, "CFI = " + str(rnd(fits["cfi"], 3)) + ", TLI = " + str(rnd(fits["tli"], 3)) + ", RMSEA = " + str(rnd(fits["rmsea"], 3)) + ", SRMR = " + str(rnd(fits["srmr"], 3)) + "."),
                assumption("estimator", "Two-stage estimation note", None, "Stage 1 estimates the orthogonal measurement model; stage 2 regresses standardized regression factor scores. Interpret as a composite two-stage SEM."),
                assumption("causality", "Model specification", None, "Paths are directional by specification; causal claims require design and theory, not fit alone."),
            ],
        )
        return

    if TECHNIQUE == "mixed-effects":
        outcome_col = next(c for c in COLUMNS if c["role"] == "outcome")
        pred_cols = [c for c in COLUMNS if c["role"] == "predictor"]
        group_col = next(c for c in COLUMNS if c["role"] == "group")
        out_idx = col_index(outcome_col["name"])
        pred_idxs = [col_index(c["name"]) for c in pred_cols]
        grp_idx = col_index(group_col["name"])
        data = []
        for row in MATRIX:
            g = str(row[grp_idx]).strip() if row[grp_idx] is not None else ""
            if g == "":
                continue
            raw_y = str(row[out_idx]).strip() if row[out_idx] is not None else ""
            try:
                yv = float(raw_y)
            except ValueError:
                continue
            nums = []
            ok = True
            for idx in pred_idxs:
                raw = str(row[idx]).strip() if row[idx] is not None else ""
                try:
                    v = float(raw)
                    if not math.isfinite(v):
                        ok = False
                        break
                    nums.append(v)
                except ValueError:
                    ok = False
                    break
            if ok:
                data.append((yv, nums, g))
        n = len(data)
        if n < 10:
            raise ValueError("Mixed-effects model needs at least 10 complete rows.")
        group_names = sorted(set(d[2] for d in data))
        if len(group_names) < 3:
            raise ValueError("Mixed-effects model needs at least three clusters in the grouping column.")
        groups_map = {g: [] for g in group_names}
        for i, d in enumerate(data):
            groups_map[d[2]].append(i)
        clusters = [groups_map[g] for g in group_names]
        y = [d[0] for d in data]
        X = [[1.0] + d[1] for d in data]
        def profile(loglam):
            return mixed_profile(loglam, y, X, clusters)
        grid = [(-8.0 + i * 0.5) for i in range(33)]
        best_log = grid[0]
        best_val = profile(best_log)["loglik"]
        for gl in grid[1:]:
            v = profile(gl)["loglik"]
            if v > best_val:
                best_val = v
                best_log = gl
        lo = best_log - 0.5
        hi = best_log + 0.5
        gr = (math.sqrt(5.0) - 1.0) / 2.0
        c1 = hi - gr * (hi - lo)
        c2 = lo + gr * (hi - lo)
        f1 = profile(c1)["loglik"]
        f2 = profile(c2)["loglik"]
        for _ in range(50):
            if f1 > f2:
                hi, c2, f2 = c2, c1, f1
                c1 = hi - gr * (hi - lo)
                f1 = profile(c1)["loglik"]
            else:
                lo, c1, f1 = c1, c2, f2
                c2 = lo + gr * (hi - lo)
                f2 = profile(c2)["loglik"]
        best_log = (lo + hi) / 2.0
        fit = profile(best_log)
        beta = fit["beta"]
        sigma2 = fit["sigma2"]
        tau2 = fit["lam"] * sigma2
        icc = fit["lam"] / (1.0 + fit["lam"])
        cov = [[sigma2 * v for v in row] for row in invert_matrix(fit["xtvx"])]
        kpar = len(beta) + 2
        ll = fit["loglik"]
        aic = -2.0 * ll + 2.0 * kpar
        bic = -2.0 * ll + kpar * math.log(n)
        zc = z_quantile(1.0 - alpha / 2.0)
        coef_rows = []
        for j in range(len(beta)):
            se = math.sqrt(max(0.0, cov[j][j]))
            t = beta[j] / se if se > 0 else None
            pv = normal_two_sided_p(t) if t is not None else None
            name = "(Intercept)" if j == 0 else pred_cols[j - 1]["name"]
            coef_rows.append([name, rnd(beta[j]), rnd(se), rnd(t), rnd(pv, 12), rnd(beta[j] - zc * se), rnd(beta[j] + zc * se)])
        cluster_rows = [[g, len(groups_map[g])] for g in group_names]
        stats = [
            stat("n", "Observations (N)", n),
            stat("clusters", "Clusters", len(group_names)),
            stat("tau2", "Random intercept variance", tau2),
            stat("sigma2", "Residual variance", sigma2),
            stat("icc", "Intraclass correlation (ICC)", icc),
            stat("loglik", "Log-likelihood", ll),
            stat("aic", "AIC", aic),
            stat("bic", "BIC", bic),
        ]
        emit(
            "Linear mixed-effects model predicting " + outcome_col["name"] + " with random intercepts for " + group_col["name"] + ": ICC = " + str(rnd(icc, 3)) + ", logLik = " + str(rnd(ll, 3)) + ", N = " + str(n) + " observations in " + str(len(group_names)) + " clusters.",
            stats,
            [
                {"id": "fixed_effects", "title": "Fixed effects", "columns": ["Term", "Estimate", "Std. Error", "z", "p", "CI lower", "CI upper"], "rows": coef_rows},
                {"id": "variance_components", "title": "Variance components", "columns": ["Component", "Variance"], "rows": [["Random intercept (" + group_col["name"] + ")", rnd(tau2)], ["Residual", rnd(sigma2)]]},
                {"id": "clusters", "title": "Cluster sizes", "columns": [group_col["name"], "Observations"], "rows": cluster_rows},
            ],
            [
                assumption("clusters", "Enough clusters", len(group_names) >= 10, str(len(group_names)) + " clusters; 10+ clusters are recommended for stable random-effect estimates.", len(group_names)),
                assumption("cluster_size", "At least two observations per cluster", min(len(v) for v in clusters) >= 2, "Smallest cluster has " + str(min(len(v) for v in clusters)) + " observations."),
                assumption("residual_normality", "Approximate residual normality", None, "Inspect residuals; mixed-model inference assumes approximately normal random effects and residuals."),
                assumption("estimator", "Maximum likelihood estimator", None, "Variance components are estimated by maximum likelihood; z tests use large-sample normal approximations."),
            ],
        )
        return

    if TECHNIQUE == "power":
        test = str(OPTIONS.get("powerTest") or "")
        if test not in ("two-sample-t", "paired-t", "correlation"):
            raise ValueError("Unknown power test: " + test)
        d = float(OPTIONS.get("effectSize"))
        target = float(OPTIONS.get("targetPower"))
        if d <= 0 or target <= 0 or target >= 1:
            raise ValueError("Power planning needs a positive effect size and target power between 0 and 1.")
        if test == "correlation" and d >= 1:
            raise ValueError("For a correlation, the planned effect size is Pearson r and must be below 0.99.")
        z_alpha = z_quantile(1.0 - alpha / 2.0)
        z_beta = z_quantile(target)
        n_rows = len(MATRIX)
        if test == "two-sample-t":
            n_per_group = math.ceil(2.0 * ((z_alpha + z_beta) / d) ** 2)
            required_total = n_per_group * 2
            achieved_n = max(1.0, n_rows / 2.0)
            zr = d * math.sqrt(achieved_n / 2.0)
            achieved = norm_cdf(zr - z_alpha) + norm_cdf(-zr - z_alpha)
            unit = "per group"
            required = n_per_group
        elif test == "paired-t":
            n_pairs = math.ceil(((z_alpha + z_beta) / d) ** 2)
            required_total = n_pairs
            achieved_n = max(1.0, float(n_rows))
            zr = d * math.sqrt(achieved_n)
            achieved = norm_cdf(zr - z_alpha) + norm_cdf(-zr - z_alpha)
            unit = "pairs"
            required = n_pairs
        else:
            if abs(d) < 1e-6:
                raise ValueError("Planned correlation must be non-zero.")
            zr_req = abs(math.atanh(d))
            n_total = math.ceil(((z_alpha + z_beta) / zr_req) ** 2 + 3.0)
            required_total = n_total
            achieved_n = max(1.0, float(n_rows))
            zr = abs(math.atanh(d)) * math.sqrt(max(achieved_n - 3.0, 0.0))
            achieved = norm_cdf(zr - z_alpha) + norm_cdf(-zr - z_alpha)
            unit = "total"
            required = n_total
        stats = [
            stat("test", "Power test", test),
            stat("effect_size", "Planned effect size", d),
            stat("alpha", "Alpha (two-sided)", alpha),
            stat("target_power", "Target power", target),
            stat("required", "Required N (" + unit + ")", required),
            stat("required_total", "Required total N", required_total),
            stat("available_n", "Rows in dataset version", n_rows),
            stat("achieved_power", "Achieved power at dataset size", achieved),
        ]
        emit(
            "Power plan for " + test + " (effect size = " + str(rnd(d, 3)) + ", alpha = " + str(alpha) + "): requires " + str(required_total) + " observations for " + str(int(round(target * 100))) + "% power; the current version (N = " + str(n_rows) + ") achieves " + str(rnd(achieved * 100, 1)) + "% power.",
            stats,
            [
                {"id": "plan", "title": "Power plan", "columns": ["Test", "Effect size", "Alpha", "Target power", "Required total N", "Achieved power (N=" + str(n_rows) + ")"], "rows": [[test, rnd(d, 4), rnd(alpha, 4), rnd(target, 4), required_total, rnd(achieved, 4)]]},
            ],
            [
                assumption("target_power", "Achieved power meets target", achieved >= target - 1e-9, "Achieved power at N = " + str(n_rows) + " is " + str(rnd(achieved, 3)) + " versus target " + str(rnd(target, 3)) + ".", achieved),
                assumption("method", "Normal approximation", None, "Sample sizes use standard closed-form normal approximations for two-sided tests."),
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
