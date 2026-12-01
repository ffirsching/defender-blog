import type { Listing } from '../models/Listing.js';

export function mergeComparisListings(
  existingListings: Listing[],
  scrapedListings: Listing[],
  crawlComplete: boolean,
): Listing[] {
  if (!crawlComplete) {
    throw new Error('Cannot update Comparis listing availability from an incomplete crawl.');
  }

  const scrapedByPartnerUrl = new Map<string, Listing>();
  const scrapedByListingUrl = new Map<string, Listing>();
  for (const listing of scrapedListings) {
    const partnerUrl = listing.partnerUrl?.trim();
    if (!partnerUrl) {
      throw new Error(`Scraped Comparis listing is missing its partner URL: ${listing.url}`);
    }
    if (scrapedByPartnerUrl.has(partnerUrl)) {
      throw new Error(`Duplicate Comparis partner URL found: ${partnerUrl}`);
    }
    const normalizedListing = { ...listing, partnerUrl };
    scrapedByPartnerUrl.set(partnerUrl, normalizedListing);
    scrapedByListingUrl.set(normalizedListing.url, normalizedListing);
  }

  const matchedPartnerUrls = new Set<string>();
  const mergedListings = existingListings.map((existing) => {
    const existingPartnerUrl = existing.partnerUrl?.trim();
    const current = existingPartnerUrl
      ? scrapedByPartnerUrl.get(existingPartnerUrl)
      : scrapedByListingUrl.get(existing.url);

    if (!current) {
      return { ...existing, active: false };
    }

    const partnerUrl = current.partnerUrl!;
    matchedPartnerUrls.add(partnerUrl);
    const priceHistory = existing.priceHistory ?? [];
    const currentPrice = current.priceChf ?? 0;
    const lastPrice = priceHistory[priceHistory.length - 1];
    const updatedPriceHistory = !lastPrice || lastPrice.priceChf !== currentPrice
      ? [...priceHistory, { priceChf: currentPrice, timestamp: new Date().toISOString() }]
      : priceHistory;

    return {
      ...existing,
      ...current,
      partnerUrl,
      active: true,
      priceHistory: updatedPriceHistory,
    };
  });

  for (const listing of scrapedListings) {
    const partnerUrl = listing.partnerUrl!;
    if (matchedPartnerUrls.has(partnerUrl)) continue;

    mergedListings.push({
      ...listing,
      active: true,
      priceHistory: [
        {
          priceChf: listing.priceChf ?? 0,
          timestamp: new Date().toISOString(),
        },
      ],
    });
  }

  return mergedListings;
}
