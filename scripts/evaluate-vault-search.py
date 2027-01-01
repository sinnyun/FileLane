"""Evaluate saved asset search rankings without accessing the asset vault."""

import argparse
import json
import math
from pathlib import Path
import sys
import unittest


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key!r}")
        result[key] = value
    return result


def read_json(path):
    with Path(path).open(encoding="utf-8-sig") as source:
        return json.load(source, object_pairs_hook=unique_object)


def query_map(document, name):
    if not isinstance(document, dict) or not isinstance(document.get("queries"), list):
        raise ValueError(f"{name} must contain a queries array")
    queries = {}
    for query in document["queries"]:
        if not isinstance(query, dict) or not valid_id(query.get("id")):
            raise ValueError(f"{name}: each query needs a nonempty string id")
        query_id = query["id"]
        if query_id in queries:
            raise ValueError(f"{name}: duplicate query id {query_id!r}")
        queries[query_id] = query
    if not queries:
        raise ValueError(f"{name}: queries must not be empty")
    return queries


def valid_id(value):
    return isinstance(value, str) and bool(value.strip())


def dcg(grades):
    return sum((2**grade - 1) / math.log2(rank + 2) for rank, grade in enumerate(grades))


def evaluate(truth_document, result_document):
    truth = query_map(truth_document, "ground truth")
    results = query_map(result_document, "results")
    if truth.keys() != results.keys():
        missing = sorted(truth.keys() - results.keys())
        extra = sorted(results.keys() - truth.keys())
        raise ValueError(f"Query IDs differ. Missing results: {missing}; unexpected results: {extra}")

    rows = []
    latencies = []
    for query_id, query in truth.items():
        relevance = query.get("relevance")
        if not isinstance(relevance, dict) or any(
            not valid_id(key) or type(grade) is not int or not 0 <= grade <= 10
            for key, grade in relevance.items()
        ):
            raise ValueError(f"{query_id}: relevance must map asset IDs to integer grades from 0 to 10")
        result = results[query_id]
        ranked = result.get("rankedIds")
        if not isinstance(ranked, list) or any(not valid_id(item) for item in ranked):
            raise ValueError(f"{query_id}: rankedIds must be an array of nonempty asset IDs")
        if len(set(ranked)) != len(ranked):
            raise ValueError(f"{query_id}: rankedIds contains duplicate asset IDs")
        latency = result.get("latencyMs")
        if type(latency) not in (int, float) or not math.isfinite(latency) or latency < 0:
            raise ValueError(f"{query_id}: latencyMs must be a finite nonnegative number")
        latencies.append(latency)
        relevant = {item for item, grade in relevance.items() if grade > 0}
        ideal = dcg(sorted(relevance.values(), reverse=True)[:10])
        recall = len(relevant.intersection(ranked[:20])) / len(relevant) if relevant else None
        ndcg = dcg([relevance.get(item, 0) for item in ranked[:10]]) / ideal if ideal else None
        full = query.get("fullGrade", max(relevance.values(), default=0))
        if type(full) is not int or not 0 <= full <= 10 or (relevant and not full):
            raise ValueError(f"{query_id}: invalid fullGrade")
        first = next((rank for rank, key in enumerate(ranked, 1)
                      if full and relevance.get(key, 0) >= full), None)
        rows.append({"id": query_id, "recallAt20": recall, "ndcgAt10": ndcg, "latencyMs": latency,
                     "hitAt50": bool(relevant.intersection(ranked[:50])) if relevant else None,
                     "firstFullRank": first, "falseReturn": bool(ranked) if not relevant else None})

    scored = [row for row in rows if row["recallAt20"] is not None]
    no_answer = [row for row in rows if row["falseReturn"] is not None]
    return {
        "queryCount": len(rows),
        "hitAt50": sum(row["hitAt50"] for row in scored) / len(scored) if scored else None,
        "noAnswerCount": len(no_answer),
        "falseReturnRate": sum(row["falseReturn"] for row in no_answer) / len(no_answer) if no_answer else None,
        "scoredQueryCount": len(scored),
        "recallAt20": sum(row["recallAt20"] for row in scored) / len(scored) if scored else None,
        "ndcgAt10": sum(row["ndcgAt10"] for row in scored) / len(scored) if scored else None,
        "latencyP95Ms": sorted(latencies)[math.ceil(0.95 * len(latencies)) - 1],
        "queries": rows,
    }


class EvaluationTests(unittest.TestCase):
    def test_graded_ranking_and_zero_relevance(self):
        truth = {"queries": [
            {"id": "a", "relevance": {"x": 3, "y": 1}},
            {"id": "b", "relevance": {"z": 0}},
        ]}
        results = {"queries": [
            {"id": "b", "rankedIds": [], "latencyMs": 20},
            {"id": "a", "rankedIds": ["y", "unknown", "x"], "latencyMs": 10},
        ]}
        report = evaluate(truth, results)
        self.assertEqual(report["recallAt20"], 1)
        self.assertAlmostEqual(report["ndcgAt10"], (1 + 7 / 2) / (7 + 1 / math.log2(3)))
        self.assertEqual(report["latencyP95Ms"], 20)
        self.assertEqual(report["scoredQueryCount"], 1)

    def test_cutoffs_and_percentile(self):
        truth = {"queries": [{"id": str(i), "relevance": {"target": 1}} for i in range(20)]}
        ranked = [str(i) for i in range(20)] + ["target"]
        results = {"queries": [{"id": str(i), "rankedIds": ranked, "latencyMs": i + 1} for i in range(20)]}
        report = evaluate(truth, results)
        self.assertEqual(report["queries"][0]["firstFullRank"], 21)
        self.assertEqual(report["recallAt20"], 0)
        self.assertEqual(report["ndcgAt10"], 0)
        self.assertEqual(report["latencyP95Ms"], 19)

    def test_missing_full_match_and_false_return(self):
        truth = {"queries": [{"id": "a", "relevance": {"x": 1}, "fullGrade": 2},
                             {"id": "b", "relevance": {}}]}
        results = {"queries": [{"id": "a", "rankedIds": ["x"], "latencyMs": 1},
                               {"id": "b", "rankedIds": ["y"], "latencyMs": 2}]}
        report = evaluate(truth, results)
        self.assertIsNone(report["queries"][0]["firstFullRank"])
        self.assertEqual(report["hitAt50"], 1)
        self.assertEqual(report["falseReturnRate"], 1)
        self.assertEqual(report["noAnswerCount"], 1)

    def test_invalid_inputs(self):
        truth = {"queries": [{"id": "a", "relevance": {"x": 1}}]}
        valid = {"id": "a", "rankedIds": ["x"], "latencyMs": 1}
        for result in [
            {"queries": []}, {"queries": [valid, valid]},
            {"queries": [{**valid, "id": "b"}]},
            {"queries": [{**valid, "rankedIds": ["x", "x"]}]},
            {"queries": [{**valid, "latencyMs": float("nan")}]},
            {"queries": [{**valid, "latencyMs": True}]},
        ]:
            with self.subTest(result=result), self.assertRaises(ValueError):
                evaluate(truth, result)
        with self.assertRaises(ValueError):
            evaluate({"queries": [{"id": "a", "relevance": {"x": -1}}]}, {"queries": [valid]})
        with self.assertRaises(ValueError):
            json.loads('{"x": 1, "x": 2}', object_pairs_hook=unique_object)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ground_truth", nargs="?", help="Ground truth JSON file")
    parser.add_argument("results", nargs="?", help="Ranked results JSON file")
    parser.add_argument("--json", action="store_true", help="Print the complete report as JSON")
    parser.add_argument("--self-test", action="store_true", help="Run built-in tests")
    args = parser.parse_args()
    if args.self_test:
        if args.ground_truth or args.results:
            parser.error("--self-test cannot be combined with input files")
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(EvaluationTests)
        return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1
    if not args.ground_truth or not args.results:
        parser.error("ground_truth and results are required")
    try:
        report = evaluate(read_json(args.ground_truth), read_json(args.results))
    except (OSError, ValueError, OverflowError) as error:
        parser.exit(2, f"Error: {error}\n")
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False))
    else:
        def metric(value):
            return "N/A" if value is None else f"{value:.4f}"
        print(f"Queries: {report['queryCount']} ({report['scoredQueryCount']} scored)")
        print(f"Recall@20: {metric(report['recallAt20'])}")
        print(f"nDCG@10: {metric(report['ndcgAt10'])}")
        print(f"Hit@50: {metric(report['hitAt50'])}")
        print(f"No-answer false return rate: {metric(report['falseReturnRate'])}")
        print(f"Search p95: {report['latencyP95Ms']:.2f} ms")
    return 0


if __name__ == "__main__":
    sys.exit(main())
