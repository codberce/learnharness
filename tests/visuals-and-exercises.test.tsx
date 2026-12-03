import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	evaluateMathExpression,
	gradeClozeAnswers,
	gradeCritiqueSelection,
	gradeMatchPairs,
	parseCompareBlock,
	parsePassageBlock,
	parsePlotBlock,
	parseTimelineBlock,
	segmentAnnotatedPassage,
	shuffleMatchRights,
	validateInlineSvg,
} from "../src/core/index.ts";
import { InlineVisualBlock } from "../components/inline-visuals.tsx";
import { MarkdownBlockquote } from "../components/md-blocks.tsx";
import {
	ClozeExerciseCard,
	CritiqueExerciseCard,
	MatchExerciseCard,
} from "../components/artifacts/exercise-cards.tsx";
import {
	clozeExerciseTool,
	critiqueExerciseTool,
	matchExerciseTool,
} from "../src/agent/tools/exercises.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";

describe("Editorial callouts, inline visuals, and interactive exercises", () => {
	it("parses and renders custom-titled semantic editorial callouts while preserving test hooks", () => {
		const html = renderToStaticMarkup(
			<MarkdownBlockquote>
				<p>{"[!TIP|Truc de Bac]\nReține contrastul dintre slovă de foc și slovă făurită."}</p>
			</MarkdownBlockquote>,
		);
		assert.ok(html.includes('data-testid="md-callout"'));
		assert.ok(html.includes('data-alert-kind="tip"'));
		assert.ok(html.includes('data-testid="md-callout-label"'));
		assert.ok(html.includes("Truc de Bac"));
		assert.ok(html.includes("slovă de foc"));
		assert.ok(!html.includes("[!TIP"));
	});

	it("validates inline SVGs strictly against XSS and accepts clean diagrams", () => {
		const ok = validateInlineSvg('<svg viewBox="0 0 100 60" width="100" height="60"><rect width="100" height="60" fill="#fff"/></svg>');
		assert.equal(ok.ok, true);

		assert.equal(validateInlineSvg('<svg><script>alert(1)</script></svg>').ok, false);
		assert.equal(validateInlineSvg('<svg onload="alert(1)"><rect/></svg>').ok, false);
		assert.equal(validateInlineSvg('<svg><foreignObject><div/></foreignObject></svg>').ok, false);
		assert.equal(validateInlineSvg('<svg><a href="javascript:alert(1)">x</a></svg>').ok, false);
		assert.equal(validateInlineSvg('<svg><image href="https://evil.example/x.png"/></svg>').ok, false);
	});

	it("parses and renders compare, timeline, passage, plot, and svg inline visual blocks safely", () => {
		const compareRaw = JSON.stringify({
			title: "Romantism vs. Modernism",
			columns: [
				{ title: "Romantism", tone: "sky", points: ["Evaziune în vis și trecut"] },
				{ title: "Modernism", tone: "indigo", points: ["Estetica urâtului, ambiguitate"] },
			],
		});
		assert.ok(parseCompareBlock(compareRaw));
		const compareHtml = renderToStaticMarkup(
			<InlineVisualBlock language="compare" source={compareRaw} incomplete={false} fallback={<pre>fallback</pre>} />,
		);
		assert.ok(compareHtml.includes('data-testid="inline-visual-compare"'));
		assert.ok(compareHtml.includes("Romantism vs. Modernism"));

		const timelineRaw = JSON.stringify({
			title: "Structura eseului",
			items: [
				{ label: "1", title: "Încadrare", detail: "Modernism interbelic, 1927", tone: "indigo" },
				{ label: "2", title: "Secvențe", detail: "Titlul și estetica urâtului", tone: "emerald" },
			],
		});
		assert.ok(parseTimelineBlock(timelineRaw));
		const timelineHtml = renderToStaticMarkup(
			<InlineVisualBlock language="timeline" source={timelineRaw} incomplete={false} fallback={<pre>fallback</pre>} />,
		);
		assert.ok(timelineHtml.includes('data-testid="inline-visual-timeline"'));

		const passageRaw = JSON.stringify({
			title: "Testament (fragment)",
			source: "Tudor Arghezi, 1927",
			text: "Din bube, mucegaiuri și noroi / Iscat-am frumuseți și prețuri noi.",
			annotations: [
				{ quote: "bube, mucegaiuri și noroi", label: "Estetica urâtului", note: "Termeni din registrul argotic și al degradării.", tone: "amber" },
				{ quote: "frumuseți și prețuri noi", label: "Transfigurare", note: "Alchimia poetică ce ridică urâtul la artă.", tone: "emerald" },
			],
		});
		const passage = parsePassageBlock(passageRaw);
		assert.ok(passage);
		const segs = segmentAnnotatedPassage(passage.text, passage.annotations);
		assert.equal(segs.filter((s) => s.annotationIndex !== null).length, 2);
		const passageHtml = renderToStaticMarkup(
			<InlineVisualBlock language="passage" source={passageRaw} incomplete={false} fallback={<pre>fallback</pre>} />,
		);
		assert.ok(passageHtml.includes('data-testid="inline-visual-passage"'));
		assert.ok(passageHtml.includes("Estetica urâtului"));

		// Safe math evaluator checks
		assert.equal(evaluateMathExpression("2x^2 - 3x + 1", 3), 10);
		assert.equal(evaluateMathExpression("2^3^2", 0), 512);
		assert.ok(Math.abs((evaluateMathExpression("sin(pi/2) + ln(e)", 0) ?? 0) - 2) < 1e-9);
		assert.equal(evaluateMathExpression("process.exit(1)", 0), null);

		const plotRaw = JSON.stringify({
			title: "Parabola & integrală",
			xDomain: [-3, 3],
			yDomain: [-2, 6],
			functions: [{ expr: "x^2 - 1", label: "$f(x)=x^2-1$", tone: "indigo" }],
			points: [{ x: 0, y: -1, label: "V(0,-1)", tone: "emerald" }],
			shaded: [{ expr: "x^2 - 1", from: 1, to: 2, tone: "sky", label: "Arie" }],
		});
		assert.ok(parsePlotBlock(plotRaw));
		const plotHtml = renderToStaticMarkup(
			<InlineVisualBlock language="plot" source={plotRaw} incomplete={false} fallback={<pre>fallback</pre>} />,
		);
		assert.ok(plotHtml.includes('data-testid="inline-visual-plot"'));
		assert.ok(plotHtml.includes("<path"));

		// Streaming placeholder & malformed fallback
		const loadingHtml = renderToStaticMarkup(
			<InlineVisualBlock language="compare" source='{"title":"partial' incomplete={true} fallback={<pre>fallback</pre>} />,
		);
		assert.ok(loadingHtml.includes('data-testid="inline-visual-loading"'));
		const fallbackHtml = renderToStaticMarkup(
			<InlineVisualBlock language="compare" source="{not valid json" incomplete={false} fallback={<pre>fallback-code</pre>} />,
		);
		assert.ok(fallbackHtml.includes("fallback-code"));
	});

	it("grades and renders Cloze, Match, and Critique exercises accurately (including Romanian diacritics)", async () => {
		// 1. Cloze
		const cloze = {
			title: "Citat cheie din Testament",
			template: "Cartea este o {{b1}} între generații și îmbină {{b2}} cu slova făurită.",
			blanks: [
				{ id: "b1", answer: "treaptă" },
				{ id: "b2", answer: "slova de foc" },
			],
			wordBank: ["treaptă", "slova de foc", "evaziune"],
		};
		const clozeRes = gradeClozeAnswers(cloze, { b1: "treapta", b2: "Slova de foc" });
		assert.equal(clozeRes.correct, true);
		assert.equal(clozeRes.score, 1);
		const clozeMiss = gradeClozeAnswers(cloze, { b1: "evaziune", b2: "slova de foc" });
		assert.equal(clozeMiss.correct, false);
		assert.equal(clozeMiss.score, 0.5);
		const clozeHtml = renderToStaticMarkup(<ClozeExerciseCard exercise={cloze} seedKey="s1" />);
		assert.ok(clozeHtml.includes('data-testid="cloze-exercise-card"'));

		// 2. Match
		const match = {
			title: "Figuri de stil în Testament",
			pairs: [
				{ id: "p1", left: "slova de foc", right: "inspirația / harul poetic" },
				{ id: "p2", left: "slova făurită", right: "truda meșteșugului artistic" },
			],
			distractorRights: ["ironie romantică"],
		};
		const shuffled = shuffleMatchRights(match, "seed-42");
		assert.equal(shuffled.length, 3);
		const matchOk = gradeMatchPairs(match, {
			p1: "inspirația / harul poetic",
			p2: "truda meșteșugului artistic",
		});
		assert.equal(matchOk.correct, true);
		const matchHtml = renderToStaticMarkup(<MatchExerciseCard exercise={match} seedKey="seed-42" />);
		assert.ok(matchHtml.includes('data-testid="match-exercise-card"'));

		// 3. Critique
		const critique = {
			title: "Găsește eroarea din demonstrație",
			kind: "proof" as const,
			segments: [
				{ id: "s1", label: "Pas 1", text: "Fie $a = b$.", isFlawed: false, explanation: "Ipoteză validă." },
				{ id: "s2", label: "Pas 2", text: "Împărțim prin $a - b$.", isFlawed: true, explanation: "Împărțire la zero deoarece $a - b = 0$." },
			],
		};
		const critOk = gradeCritiqueSelection(critique, ["s2"]);
		assert.equal(critOk.correct, true);
		assert.equal(critOk.score, 1);
		const critBad = gradeCritiqueSelection(critique, ["s1"]);
		assert.equal(critBad.correct, false);
		assert.deepEqual(critBad.missedFlaws, ["s2"]);
		assert.deepEqual(critBad.falsePositives, ["s1"]);
		const critHtml = renderToStaticMarkup(<CritiqueExerciseCard exercise={critique} />);
		assert.ok(critHtml.includes('data-testid="critique-exercise-card"'));

		// Tool execution sanity
		const cOut = await clozeExerciseTool.execute("c1", cloze);
		assert.equal((cOut.details as { title: string }).title, cloze.title);
		const mOut = await matchExerciseTool.execute("m1", match);
		assert.equal((mOut.details as { pairs: unknown[] }).pairs.length, 2);
		const kOut = await critiqueExerciseTool.execute("k1", critique);
		assert.equal((kOut.details as { segments: unknown[] }).segments.length, 2);
	});

	it("wires fit-over-novelty visual and evaluation freedom into Teacher and Practice prompts", () => {
		const teacher = composeInstructions("teacher");
		assert.match(teacher, /Fit over novelty/i);
		assert.match(teacher, /```compare/);
		assert.match(teacher, /```passage/);
		assert.match(teacher, /```plot/);
		assert.match(teacher, /cloze_exercise/);
		assert.match(teacher, /match_exercise/);
		assert.match(teacher, /critique_exercise/);

		const practice = composeInstructions("practice");
		assert.match(practice, /cloze_exercise/);
		assert.match(practice, /never force an interactive card/i);
	});
});
