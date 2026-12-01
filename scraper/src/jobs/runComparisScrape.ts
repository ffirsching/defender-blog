import { ComparisScraper } from "../scrapers/comparis.js";
import { loadConfig } from "../services/config.js";
import type { Listing } from '../models/Listing.js';
import fs from "fs/promises";
import path from "path";
import { performance } from 'node:perf_hooks';
import { mergeComparisListings } from '../services/comparisPersistence.js';

const config = loadConfig();
const requestedModelName = process.argv[2];
const models = requestedModelName
    ? config.models.filter((model) => model.name === requestedModelName)
    : config.models;

if (requestedModelName && models.length === 0) {
    throw new Error(`No Comparis model configured with name "${requestedModelName}".`);
}

for (const model of models) {

    console.log(`Scraping ${model.name}`);
    const modelStartedAt = performance.now();

    const scraper = new ComparisScraper(
        model.url,
        model.name,
    );

    const scrapeStartedAt = performance.now();
    const listings = await scraper.run();
    const scrapeDuration = performance.now() - scrapeStartedAt;

    const saveStartedAt = performance.now();
    await saveListings(model.name, listings);
    const saveDuration = performance.now() - saveStartedAt;
    console.log(`[timing] comparis model=${model.name} scrape=${scrapeDuration.toFixed(0)}ms save=${saveDuration.toFixed(0)}ms total=${(performance.now() - modelStartedAt).toFixed(0)}ms`);
}

async function saveListings(name: string, listings: Listing[]) {

    const filename = `${slugify(name)}.json`;
    const outputPath = path.join(process.cwd(), "../public/data", filename);

    await fs.mkdir(
        path.dirname(outputPath),
        { recursive: true }
    );

    // Check if file exists and load existing listings
    let existingListings: Listing[] = [];
    try {
        const existingData = await fs.readFile(outputPath, 'utf-8');
        existingListings = JSON.parse(existingData);
    } catch (err) {
        // File doesn't exist, start fresh
        if (!(err instanceof Error) || !('code' in err) || err.code !== 'ENOENT') throw err;
    }

    const mergedListings = mergeComparisListings(existingListings, listings, true);

    await fs.writeFile(outputPath, JSON.stringify(mergedListings, null, 2), "utf-8");

    const inactiveCount = mergedListings.filter((listing) => listing.active === false).length;
    console.log(`Saved ${listings.length} scraped listings (total: ${mergedListings.length}, inactive: ${inactiveCount}) -> ${filename}`);
}

function slugify(name: string) {
  return 'comparis-'.concat(
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, ""));
}