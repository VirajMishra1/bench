# Grounded Research Briefs v1

This is Bench's first controlled benchmark contract. Every agent receives the
same synthetic sources and must return:

```json
{ "answer": "...", "citations": ["S1"] }
```

The grader is deterministic and versioned. Seventy percent measures required
answer facts; thirty percent measures citation precision/recall. Invented
source IDs invalidate the case. No LLM judge is used.

Production traffic and owner-reported success rates must never be mixed with
this score. A public Bench result should include suite version, grader version,
case count, repetition count, date, latency, and cost.
