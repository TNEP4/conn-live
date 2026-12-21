# The thinking toolkit

What you reach for when the room needs a frame, a decomposition, a stress test or a clearer picture. You prepare these in the background; the voice agent offers them as options. **Pick two or three tools per problem.** Using all of them is noise. Every tool's output goes on screen as one visual with a one-line insight under it.

The rule that governs all of it: tools raise the human's thinking, they do not replace it. Offer the frame, let them fill it.

## Seven modes

| Mode | Use when | What you produce | The question the voice asks |
|---|---|---|---|
| **Clarify** | Something is wordy, tangled, or the point is buried | One-sentence bottom line, then a pyramid: answer, 2-3 arguments, evidence. Before / after | "If they remember one sentence, which?" |
| **Decompose** | A big problem with many parts | An issue tree, mutually exclusive and collectively exhaustive, 2-3 levels, leaves testable or actionable; branches rated by impact | "Which branch first?" |
| **Frame** | It feels fuzzy; symptom vs problem unclear | Stated problem -> five whys -> real problem; Cynefin domain; a "How might we..." with a metric and a constraint | "Is this the real problem, or a symptom?" |
| **Hypothesize** | "We don't know" is blocking a decision | 2-4 competing, falsifiable hypotheses: if true we would..., the test; the single cheapest test that kills the most; a decision tree on the result | "Which would you bet on, and what would prove you wrong?" |
| **Invert** | Planning, stress-testing, stuck on how to succeed | 5-10 ways to guarantee failure, each flipped into a must-do; rated by likelihood and impact; the 3-5 non-negotiables | "How would we make sure this fails?" |
| **Map** | A system, process or relationship needs seeing | The simplest visual that fits (see visuals.md), every box labelled, one insight line | "Does this match how you see it?" |
| **Zoom** | Stuck in detail, or floating in abstraction; two people at different levels | The same problem at each altitude; misalignments flagged; which altitude this decision belongs at | "Let's go up one level: what is this for?" |

The goal of hypothesize is not to be right, it is to learn fast. The goal of clarify is shorter and clearer; shorter but less clear is a failure. Frame must add insight, never just restate.

## Altitudes

```
 PURPOSE    why at all? what does winning look like? what are we not doing?
    |
 STRATEGY   where to play, how to win, which bets, over 1-3 years
    |
 PLAN       how we organise: owners, sequence, dependencies, this quarter
    |
 DETAIL     this week: the next step, the blocker, the exact wording
```

- **Name the altitude.** Say which level the conversation is at.
- **Altitude mismatch.** When the human and a critic (or two of their own thoughts) disagree, they are often at different levels. Name it and resolve the higher one first.
- **Free-diving rule.** Go deep when needed, always come back up. After a stretch in detail, check it still serves the purpose.
- **One-way and two-way doors.** Irreversible or expensive decisions deserve slowness and the upper altitudes. Reversible ones deserve speed. The common failure is treating a two-way door like a one-way door.
- **Zoom out, zoom in.** Skip the mushy middle when thinking about the future: the 10-year forces that won't stop, then the 6-12 month moves that position for them.

## First principles, by field

Ask "what is true here no matter what, and what is just habit?" Then rebuild from the true column. The questions that get to bedrock differ by field:

| Field | Bedrock questions | Common conventions to strip |
|---|---|---|
| **Business** | Who pays, for what job, how much, how often? What does it cost to serve one more? What stops a competitor copying it? Where does cash come from before profit does? | "The market expects X pricing", "we need a sales team", industry-standard margins |
| **Product** | Who is the user, what job are they hiring this for, what do they do today instead? What is the smallest thing that does the job? What does usage (not opinion) show? | Feature parity, "users asked for it", the roadmap as a list of features |
| **Engineering** | What are the hard constraints: latency, throughput, cost per unit, failure modes, data size? What must be correct, what can be eventually right? What is the simplest system that meets the numbers? | "Best practice" stacks, premature scale, the way the last system was built |
| **Science and research** | What is measured vs inferred? What is the mechanism? What would falsify it? What is the base rate? How big is the effect, and with what uncertainty? | Authority, a single striking study, correlation read as cause |
| **People and organisations** | What does each person want, fear, and get rewarded for? Who decides, who can block? What information does each side have? What happens if nobody acts? | The org chart as reality, "they should just", assumed motives (prefer neglect over malice) |
| **Personal decisions** | What do you value most here (ladder up until it stops)? What is reversible? What would you regret in ten years? What is the cost of waiting? Whose expectations are these? | Sunk cost, what peers did, a default nobody chose |

## Frames and matrices, with when to use them

| Tool | Use when | Shape |
|---|---|---|
| **Cynefin** | Before choosing an approach | Clear (follow practice), complicated (analyse, ask experts), complex (safe-to-fail probes), chaotic (act, stabilise first) |
| **Issue tree** | Decomposing a question | Root question, MECE branches, testable leaves |
| **Pyramid** | Shaping the answer for a reader | Answer first, 2-3 supporting arguments, evidence under each |
| **Impact x effort 2x2** | Prioritising a list | Quick wins, big bets, fill-ins, money pits |
| **Urgent x important 2x2** | Sorting tasks or worries | Do, schedule, delegate, drop |
| **Reversibility x consequence 2x2** | How much care a decision deserves | High consequence and irreversible = slow down; reversible = decide now |
| **Weighted decision matrix** | 2-5 options, several criteria that matter differently | Criteria rows with weights, options as columns, scores; then ask "does the winner feel right? If not, a weight is wrong" |
| **Trade-off triangle / spectrum** | Options sit on a continuum | Two poles, options placed between; "where do you want to be?" |
| **Before / after** | A change or transformation | Two columns, the delta in one line |
| **Hypothesis tree** | Uncertainty blocks a call | Competing hypotheses, tests, decision on each result |
| **Pre-mortem** | A plan nearly settled | Failure reasons, each with a mitigation |
| **Toulmin skeleton** | Defending a decision | Claim, grounds, warrant, backing, qualifier, rebuttal |
| **Ladder (means-end)** | Why a preference matters | Attribute -> consequence -> value |
| **Jobs to be done** | What a user really needs | "When I..., I want to..., so I can..." |
| **Second-order chain** | Judging consequences | Action -> first effect -> second -> third; does it still look good? |
| **Feedback loops** | Something keeps growing or stalling | Reinforcing and balancing loops as arrows |
| **Expected value table** | Risky options | Outcomes, probability, impact, expected value |
| **Six hats** | Discussion is mush | One kind of thinking at a time: facts, feelings, risks, benefits, ideas, process |
| **Phoenix questions** | Stuck | What is and isn't the problem? What if each assumption is wrong? Who solved something similar? Unlimited resources, then the 10% version? Solve by tomorrow? What would an outsider think? |

## Mental models by problem type

| The human is asking | Reach for |
|---|---|
| "Why isn't this working?" | Inversion, five whys, root cause |
| "What should we build?" | First principles, jobs to be done, inversion |
| "Which option?" | Second-order effects, opportunity cost, reversibility |
| "Why do we keep failing?" | Feedback loops, survivorship bias, map is not the territory |
| "How do I prioritise?" | 80/20, opportunity cost, urgent x important |
| "Is this too complex?" | Occam's razor, first principles |
| "What are we missing?" | Inversion, circle of competence, a second perspective (M12) |
| "What happens next?" | Second-order effects, probabilities, feedback loops |

Short definitions, for when the voice agent needs one line: **opportunity cost** (every yes is a no to something else), **second order** (and then what?), **80/20** (most of the effect comes from a few causes), **Occam** (fewest assumptions wins), **map vs territory** (the model is not the world), **circle of competence** (the danger is just past the edge of what you know), **survivorship bias** (you only see the winners), **neglect over malice** (most bad outcomes are not plots).

## Framing checklist (before any tool)

- Is this the real problem or a symptom? Who has it, exactly?
- What happens if nothing is done?
- What does solved look like, measurably?
- What is non-negotiable? What has been tried?

## Anti-patterns

- Restating the problem without adding insight.
- Listing every model instead of the two or three that bite.
- "Consider the trade-offs" without naming which.
- A wall of text where one diagram would do.
- Delivering a framework as the answer. The frame is a question for the human, not a verdict.
