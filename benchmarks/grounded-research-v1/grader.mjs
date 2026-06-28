function normalize(value) {
  return String(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9$%]+/g, " ")
    .trim();
}

export function gradeCase(testCase, output) {
  if (!output || typeof output.answer !== "string" || !Array.isArray(output.citations)) {
    return {
      score: 0,
      answer_score: 0,
      citation_score: 0,
      valid: false,
      errors: ["Output must contain string `answer` and array `citations`."],
    };
  }

  const answer = normalize(output.answer);
  const terms = testCase.expected.answer_terms;
  const matchedTerms = terms.filter((term) => answer.includes(normalize(term)));
  const answerScore = terms.length ? matchedTerms.length / terms.length : 1;

  const available = new Set(testCase.input.sources.map((source) => source.id));
  const supplied = new Set(output.citations.map(String));
  const expected = new Set(testCase.expected.citations);
  const truePositive = [...supplied].filter((id) => expected.has(id)).length;
  const precision = supplied.size ? truePositive / supplied.size : 0;
  const recall = expected.size ? truePositive / expected.size : 1;
  const citationScore = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const invented = [...supplied].filter((id) => !available.has(id));
  const errors = invented.map((id) => `Unknown citation: ${id}`);
  const score = invented.length ? 0 : (answerScore * 0.7) + (citationScore * 0.3);

  return {
    score: Number(score.toFixed(4)),
    answer_score: Number(answerScore.toFixed(4)),
    citation_score: Number(citationScore.toFixed(4)),
    valid: invented.length === 0,
    matched_terms: matchedTerms,
    errors,
  };
}

export function gradeSubmission(cases, outputs) {
  const byId = new Map(outputs.map((entry) => [entry.case_id, entry.output]));
  const results = cases.map((testCase) => ({
    case_id: testCase.id,
    ...gradeCase(testCase, byId.get(testCase.id)),
  }));
  const completed = results.filter((result) => byId.has(result.case_id));
  const mean = completed.length
    ? completed.reduce((sum, result) => sum + result.score, 0) / completed.length
    : 0;
  return {
    suite_id: "grounded-research",
    suite_version: "1.0.0",
    grader_version: "1.0.0",
    completed_cases: completed.length,
    total_cases: cases.length,
    score: Number(mean.toFixed(4)),
    results,
  };
}
