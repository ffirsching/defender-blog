import assert from 'node:assert/strict';
import test from 'node:test';
import type { Listing } from '../src/models/Listing.js';
import { mergeComparisListings } from '../src/services/comparisPersistence.js';

function listing(overrides: Partial<Listing> = {}): Listing {
  return {
    title: 'Defender',
    url: 'https://www.comparis.ch/carfinder/marktplatz/details/show/1',
    partnerUrl: 'https://partner.example/listing/1',
    source: 'comparis',
    scrapedAt: '2026-12-01T00:00:00.000Z',
    priceChf: 10000,
    priceHistory: [],
    ...overrides,
  };
}

test('merges by partner URL, preserves old records, and marks missing records inactive', () => {
  const existing = [
    listing({ title: 'Old title', priceHistory: [{ priceChf: 9000, timestamp: '2026-11-01T00:00:00.000Z' }] }),
    listing({
      title: 'Legacy listing',
      url: 'https://www.comparis.ch/carfinder/marktplatz/details/show/2',
      partnerUrl: undefined,
    }),
    listing({
      title: 'No longer listed',
      url: 'https://www.comparis.ch/carfinder/marktplatz/details/show/3',
      partnerUrl: 'https://partner.example/listing/3',
    }),
  ];
  const scraped = [
    listing({
      title: 'Updated title',
      url: 'https://www.comparis.ch/carfinder/marktplatz/details/show/101',
      priceChf: 10000,
    }),
    listing({
      title: 'Legacy listing updated',
      url: 'https://www.comparis.ch/carfinder/marktplatz/details/show/2',
      partnerUrl: 'https://partner.example/listing/2',
    }),
    listing({
      title: 'New listing',
      url: 'https://www.comparis.ch/carfinder/marktplatz/details/show/4',
      partnerUrl: 'https://partner.example/listing/4',
    }),
  ];

  const merged = mergeComparisListings(existing, scraped, true);

  assert.equal(merged.length, 4);
  assert.equal(merged[0].title, 'Updated title');
  assert.equal(merged[0].active, true);
  assert.equal(merged[0].priceHistory.length, 2);
  assert.equal(merged[1].partnerUrl, 'https://partner.example/listing/2');
  assert.equal(merged[1].active, true);
  assert.equal(merged[2].active, false);
  assert.equal(merged[3].title, 'New listing');
  assert.equal(merged[3].active, true);
});

test('refuses to merge incomplete crawls or listings without partner URLs', () => {
  assert.throws(() => mergeComparisListings([], [listing()], false), /incomplete crawl/);
  assert.throws(
    () => mergeComparisListings([], [listing({ partnerUrl: undefined })], true),
    /missing its partner URL/,
  );
});
