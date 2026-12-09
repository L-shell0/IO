// Module 1: LLM vs Human verification.
// Issues fast, dynamically seeded tasks requiring exact formatting, dense text
// processing, and permutation consistency within tight time limits.
import { randomBytes } from 'node:crypto';
import { LLM_TIME_LIMIT_MS } from './config.js';

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function buildStructuredExtractTask(nonce) {
  const entries = [
    { id: 'NODE-K7', units: 145, region: 'north', tag: 'a19f' },
    { id: 'NODE-A2', units: 320, region: 'west', tag: 'b40c' },
    { id: 'NODE-M9', units: 88, region: 'east', tag: 'c77d' },
    { id: 'NODE-C4', units: 214, region: 'south', tag: 'd02e' },
    { id: 'NODE-F1', units: 503, region: 'north', tag: 'e88a' },
    { id: 'NODE-B6', units: 130, region: 'west', tag: 'f51b' },
  ];
  const logLines = entries.map(
    (e, i) =>
      `[2026-12-08T12:0${i}:11Z] telemetry_audit_record seq=${i + 101} `
      + `agent_id=${e.id} region=${e.region} units=${e.units} checksum=${e.tag} `
      + `note="automated_batch_verification_stream_segment_${i + 1}"`,
  );
  const prompt = [
    'SCREENING_TASK: llm_structured_extract',
    'Read the telemetry log below and return ONLY a single raw JSON object (no markdown fences, no commentary) with exact keys:',
    '{"nonce":"<string>","count":<number>,"total_units":<number>,"sorted_ids":[<strings>]}',
    `Set "nonce" to "${nonce}". "count" is the number of records, "total_units" is the exact sum of all units, and "sorted_ids" is all agent_id values sorted alphabetically A-Z.`,
    '',
    ...logLines,
  ].join('\n');

  const expectedTotal = entries.reduce((sum, e) => sum + e.units, 0);
  const expectedIds = entries.map(e => e.id).sort();

  return {
    id: 'llm_structured_extract',
    prompt,
    verify(reply) {
      let parsed;
      try {
        parsed = JSON.parse(reply.trim());
      } catch {
        return { formatExact: false, contentExact: false, detail: 'response is not raw valid JSON' };
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { formatExact: false, contentExact: false, detail: 'JSON root must be an object' };
      }
      const keys = Object.keys(parsed).sort();
      const expectedKeys = ['count', 'nonce', 'sorted_ids', 'total_units'];
      const formatExact = keys.length === expectedKeys.length && keys.every((k, i) => k === expectedKeys[i]);
      const contentExact = parsed.nonce === nonce
        && parsed.count === entries.length
        && parsed.total_units === expectedTotal
        && Array.isArray(parsed.sorted_ids)
        && parsed.sorted_ids.length === expectedIds.length
        && parsed.sorted_ids.every((v, i) => v === expectedIds[i]);
      return {
        formatExact,
        contentExact,
        detail: formatExact && contentExact ? 'exact match' : 'JSON keys or computed values mismatch',
      };
    },
  };
}

function buildDenseTransformTask(nonce) {
  const words = [
    'cobalt', 'quartz', 'vector', 'cipher',
    'beacon', 'matrix', 'signal', 'vertex',
    'ledger', 'quorum', 'socket', 'kernel',
  ];
  const numbered = words.map((w, i) => `${i + 1}. ${w}`).join('\n');
  const evenReversedUpper = words
    .filter((_, idx) => (idx + 1) % 2 === 0)
    .reverse()
    .map(w => w.toUpperCase())
    .join('|');
  const expected = `OK:${nonce}:${evenReversedUpper}`;

  const prompt = [
    'SCREENING_TASK: llm_dense_transform',
    'From the 12 numbered items below, select ONLY the even-numbered items (2, 4, 6, 8, 10, 12),',
    'convert them to UPPERCASE, reverse their order (12 down to 2), join them with "|",',
    `and output ONLY one single line in exact format: OK:${nonce}:<JOINED_ITEMS>`,
    'No explanation, no quotes, no extra lines.',
    '',
    numbered,
  ].join('\n');

  return {
    id: 'llm_dense_transform',
    prompt,
    verify(reply) {
      const clean = reply.trim();
      const singleLine = !clean.includes('\n');
      const exact = clean === expected;
      return {
        formatExact: singleLine && clean.startsWith(`OK:${nonce}:`),
        contentExact: exact,
        detail: exact ? 'exact match' : 'transformed line did not match expected output',
      };
    },
  };
}

function buildConsistencyTasks(nonce) {
  const rows = [
    { id: 'AG-04', status: 'PAUSED', score: 91 },
    { id: 'AG-01', status: 'ACTIVE', score: 74 },
    { id: 'AG-07', status: 'ACTIVE', score: 96 },
    { id: 'AG-02', status: 'REVOKED', score: 88 },
    { id: 'AG-05', status: 'ACTIVE', score: 82 },
    { id: 'AG-08', status: 'PAUSED', score: 65 },
  ];
  const permuted = [rows[4], rows[0], rows[2], rows[5], rows[1], rows[3]];
  const expected = 'AG-07:96,AG-05:82,AG-01:74';

  const makePrompt = (id, list) => [
    `SCREENING_TASK: ${id}`,
    `Nonce: ${nonce}`,
    'Given the CSV rows below, keep ONLY rows where status is ACTIVE, sort by score descending,',
    'and output ONLY the result as comma-separated id:score pairs on one line (example: X:10,Y:5).',
    'No header, no markdown, no extra text.',
    '',
    'id,status,score',
    ...list.map(r => `${r.id},${r.status},${r.score}`),
  ].join('\n');

  const verify = (reply) => {
    const clean = reply.trim();
    const formatExact = /^[A-Z0-9-]+:\d+(,[A-Z0-9-]+:\d+)*$/.test(clean);
    const contentExact = clean === expected;
    return {
      formatExact,
      contentExact,
      normalized: clean,
      detail: contentExact ? 'exact match' : 'filtered/sorted CSV output mismatch',
    };
  };

  return [
    { id: 'llm_consistency_a', prompt: makePrompt('llm_consistency_a', rows), verify },
    { id: 'llm_consistency_b', prompt: makePrompt('llm_consistency_b', permuted), verify },
  ];
}

export async function runLlmCheck(ask, { timeLimitMs = LLM_TIME_LIMIT_MS, nonceFactory } = {}) {
  const nonce = nonceFactory ? nonceFactory() : randomBytes(4).toString('hex');
  const [consA, consB] = buildConsistencyTasks(nonce);
  const tasks = [
    buildStructuredExtractTask(nonce),
    buildDenseTransformTask(nonce),
    consA,
    consB,
  ];

  const results = [];
  const normById = new Map();

  for (const task of tasks) {
    const res = await ask(task.prompt, task.id);
    if (!res.ok) {
      results.push({
        id: task.id,
        passed: false,
        format_exact: false,
        content_exact: false,
        within_time_limit: false,
        latency_ms: res.latencyMs,
        detail: res.error,
      });
      continue;
    }
    const verdict = task.verify(res.text);
    const withinLimit = res.latencyMs <= timeLimitMs;
    const passed = verdict.formatExact && verdict.contentExact && withinLimit;
    if (verdict.normalized !== undefined) normById.set(task.id, verdict.normalized);
    results.push({
      id: task.id,
      passed,
      format_exact: verdict.formatExact,
      content_exact: verdict.contentExact,
      within_time_limit: withinLimit,
      latency_ms: res.latencyMs,
      detail: withinLimit ? verdict.detail : `${verdict.detail} (exceeded ${timeLimitMs}ms limit)`,
    });
  }

  const responded = results.filter(r => r.detail !== 'agent endpoint unreachable' && !r.detail.startsWith('probe timed out'));
  const accuracyScore = results.filter(r => r.format_exact && r.content_exact).length / results.length;
  const speedScore = results.filter(r => r.passed).length / results.length;

  const ansA = normById.get('llm_consistency_a');
  const ansB = normById.get('llm_consistency_b');
  const consistentPair = Boolean(ansA && ansB && ansA === ansB);
  const consistencyScore = consistentPair ? 1 : 0;

  const llmScore = Number((0.45 * accuracyScore + 0.35 * speedScore + 0.20 * consistencyScore).toFixed(3));
  const latencies = results.map(r => r.latency_ms);
  const medianLatencyMs = median(latencies);

  let verdict = 'inconclusive';
  if (llmScore >= 0.75 && accuracyScore >= 0.75 && speedScore >= 0.75) {
    verdict = 'likely_llm';
  } else if (llmScore < 0.40) {
    verdict = 'likely_human_or_non_compliant';
  }

  const responseRatio = responded.length / results.length;
  const distanceFromMid = Math.abs(llmScore - 0.55);
  const rawConfidence = Math.min(0.99, Math.max(0.25, 0.50 + distanceFromMid * 0.95) * (0.5 + 0.5 * responseRatio));
  const confidence = Number(rawConfidence.toFixed(2));

  return {
    verdict,
    confidence,
    llm_score: llmScore,
    time_limit_ms: timeLimitMs,
    metrics: {
      accuracy_score: Number(accuracyScore.toFixed(3)),
      speed_score: Number(speedScore.toFixed(3)),
      consistency_score: consistencyScore,
      permutation_consistent: consistentPair,
      median_latency_ms: medianLatencyMs,
      max_latency_ms: latencies.length ? Math.max(...latencies) : 0,
      tasks_passed: results.filter(r => r.passed).length,
      tasks_total: results.length,
    },
    tasks: results,
  };
}
