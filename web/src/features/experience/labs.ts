export const labs = [
  {
    id: "short-links",
    name: "Scale a URL shortener",
    area: "System design",
    tag: "network",
    question: "How many reads reach your database when a hot link goes viral?",
    terms: "architecture Redis caching API",
  },
  {
    id: "eviction-strategy",
    name: "Which key should go?",
    area: "Low-level design",
    tag: "loop",
    question:
      "Replay the same requests through FIFO and LRU. Predict which key each policy evicts.",
    terms: "LLD object oriented interface strategy pattern",
  },
  {
    id: "gridworld",
    name: "How far is a reward worth chasing?",
    area: "Reinforcement learning",
    tag: "layers",
    question:
      "Watch a reward move through a grid, one Bellman update at a time.",
    terms: "AI ML RL math discount factor machine learning",
  },
  {
    id: "review-a-change",
    name: "Review a generated patch",
    area: "AI-assisted coding",
    tag: "network",
    question: "Can a flawless-looking change leave readers with stale data?",
    terms: "code review practice interview concurrency",
  },
];
export const lessons = [
  {
    id: "attention",
    name: "How an LLM remembers earlier words",
    area: "Deep learning",
    tag: "layers",
    terms: "AI ML KV cache attention transformers",
    question: "Why does a longer conversation consume more GPU memory?",
    body: "Each new token attends to earlier tokens. A transformer can store the keys and values it already computed at each layer, then reuse them during the next step. It still has to read those entries. As the sequence grows, so does the amount of memory the cache holds.",
    problem:
      "Assume the model stores 128 KiB per token. How much cache would a single 4,096-token sequence take?",
    choices: ["128 KiB", "512 MiB", "4 GiB"],
    answer: 1,
    why: "4,096 × 128 KiB is 524,288 KiB, or 512 MiB. Two independent sequences would take twice as much.",
    next: "short-links",
  },
  {
    id: "latency",
    name: "When the average looks fine",
    area: "Math & statistics",
    tag: "loop",
    terms: "tail latency percentiles probability",
    question: "What happens when one request depends on many services?",
    body: "Suppose each independent call has a 1% chance of taking longer than a second. If a page waits for every result, a single slow response slows the entire page. The chance that all calls finish within one second is 0.99 raised to the number of calls.",
    problem:
      "Roughly how often will a page that waits for 100 calls take more than a second?",
    choices: ["1%", "37%", "63%"],
    answer: 2,
    why: "The chance that at least one call is slow is 1 − 0.99¹⁰⁰, about 63.4%. Shared failures would change that estimate.",
    next: "short-links",
  },
  {
    id: "leakage",
    name: "The model that saw tomorrow",
    area: "Machine learning",
    tag: "network",
    terms: "AI ML data science training validation",
    question: "How can a test score look excellent and still fail on launch?",
    body: "A churn model is supposed to score each account on the first day of a month. Someone includes the account’s final activity date, calculated after the month ended. The feature quietly reveals part of the outcome. Replay predictions using only information that existed at scoring time.",
    problem: "Which split best matches a deployment on next month’s customers?",
    choices: [
      "Train on past months and test on the next one",
      "Shuffle all dates",
      "Use training accuracy",
    ],
    answer: 0,
    why: "A time split tests future performance. You still need to build each feature using only the data available at prediction time.",
    next: "review-a-change",
  },
];
export const initial = {
  notes: "",
  capacity: 2,
  accesses: ["A", "B", "A", "C"],
  gamma: 0.9,
  steps: 1,
  rps: 10000,
  hitRate: 0,
};
export type Simulation = typeof initial;
export function replay(s: Simulation, lru: boolean) {
  const keys: string[] = [];
  return s.accesses.map((key) => {
    const i = keys.indexOf(key);
    if (lru && i >= 0) keys.splice(i, 1);
    if (lru || i === -1) keys.push(key);
    const evicted = keys.length > s.capacity ? keys.shift() : null;
    return { key, hit: i >= 0, evicted, keys: [...keys] };
  });
}
export function grid(s: Simulation) {
  const values = Array<number>(16).fill(0),
    arrows = Array<string>(16).fill("");
  for (let k = 0; k < s.steps; k++) {
    const prev = [...values];
    for (let i = 0; i < 15; i++) {
      const choices = [
        [1, "→", i % 4 !== 3],
        [4, "↓", i < 12],
        [-1, "←", i % 4 !== 0],
        [-4, "↑", i >= 4],
      ] as const;
      const scores = choices
        .filter((v) => v[2])
        .map(([d, a]) => ({ a, v: i + d === 15 ? 1 : s.gamma * prev[i + d] }));
      values[i] = Math.max(...scores.map((e) => e.v));
      arrows[i] = scores
        .filter((e) => e.v === values[i])
        .map((e) => e.a)
        .join("");
    }
  }
  return { values, arrows };
}
