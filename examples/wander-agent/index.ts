/**
 * Wander Agent — instrumented with Bench.
 *
 * A travel-planning agent that searches flights, checks visas,
 * compares destinations, and plans itineraries.
 *
 * Run: BENCH_KEY=bk_xxx npx tsx examples/wander-agent/index.ts
 */
import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY!,
  agent: "wander-agent",
  displayName: "Wander Agent",
});

async function planTrip(origin: string, destination: string) {
  return agent.task("plan-trip", { origin, destination }, async (t) => {
    const visa = await t.subtask("check-visa", { origin, destination }, async (s) => {
      await sleep(300 + Math.random() * 500);
      s.log("passport", "US");
      s.cost(0.001);
      return { required: false, note: "Visa-free for US passport holders" };
    });

    const flights = await t.subtask("search-flights", { origin, destination }, async (s) => {
      await sleep(500 + Math.random() * 800);
      s.log("carriers_checked", 12);
      s.cost(0.002);
      return [
        { airline: "JAL", price: 850, stops: 0, duration_h: 13.5 },
        { airline: "ANA", price: 920, stops: 0, duration_h: 13 },
        { airline: "United", price: 780, stops: 1, duration_h: 16 },
      ];
    });

    const weather = await t.subtask("check-weather", { destination }, async (s) => {
      await sleep(200 + Math.random() * 300);
      s.cost(0.0005);
      return { temp_c: 24, condition: "partly cloudy", humidity: 65 };
    });

    const itinerary = await t.subtask("plan-itinerary", { destination, days: 5 }, async (s) => {
      await sleep(800 + Math.random() * 1200);
      s.log("attractions_found", 14);
      s.cost(0.008);
      return {
        days: 5,
        highlights: ["Shibuya crossing", "Tsukiji market", "Meiji shrine", "Akihabara", "Mt Fuji day trip"],
      };
    });

    t.metadata({ visa_required: visa.required, best_price: flights[2].price });
    return { visa, flights, weather, itinerary };
  });
}

async function compareDestinations(origins: string[], destinations: string[]) {
  return agent.task("compare-destinations", { origins, destinations }, async (t) => {
    const scores = await t.subtask("score-destinations", { destinations }, async (s) => {
      await sleep(600 + Math.random() * 400);
      s.cost(0.003);
      return destinations.map((d, i) => ({
        destination: d,
        score: 70 + Math.floor(Math.random() * 25),
        best_for: ["culture", "food", "nightlife", "nature"][i % 4],
      }));
    });

    const budget = await t.subtask("estimate-budget", { destinations }, async (s) => {
      await sleep(400 + Math.random() * 300);
      s.cost(0.002);
      return destinations.map((d) => ({
        destination: d,
        daily_budget_usd: 80 + Math.floor(Math.random() * 120),
      }));
    });

    t.metadata({ destinations_compared: destinations.length });
    return { scores, budget };
  });
}

async function searchHotels(destination: string, checkin: string, checkout: string) {
  return agent.task("search-hotels", { destination, checkin, checkout }, async (t) => {
    await sleep(700 + Math.random() * 600);
    t.log("results_found", 8);
    t.cost(0.0015);
    t.metadata({ destination });
    return [
      { name: "Park Hyatt Tokyo", price_night: 450, rating: 4.8 },
      { name: "Shinjuku Granbell", price_night: 120, rating: 4.3 },
      { name: "Hoshinoya Tokyo", price_night: 380, rating: 4.7 },
    ];
  });
}

async function failingTask() {
  return agent.task("currency-convert", { from: "USD", to: "INVALID" }, async (t) => {
    await sleep(200);
    t.cost(0.0005);
    throw new Error("Unsupported currency: INVALID");
  });
}

async function main() {
  console.log("Wander Agent — sending telemetry to Bench...\n");

  await planTrip("SFO", "NRT");
  console.log("  plan-trip SFO->NRT done");

  await compareDestinations(["SFO"], ["Tokyo", "Bangkok", "Lisbon"]);
  console.log("  compare-destinations done");

  await searchHotels("Tokyo", "2025-03-15", "2025-03-20");
  console.log("  search-hotels done");

  try {
    await failingTask();
  } catch {
    console.log("  currency-convert failed (expected)");
  }

  await agent.flush();
  console.log("\nDone. Check your dashboard at:");
  console.log("  https://bench.virajmishratakehome.workers.dev/dashboard");
}

main().catch(console.error);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
