import * as cheerio from 'cheerio';
import { env } from '../config/env.js';
import type { Listing } from '../models/Listing.js';
import { normalizeMileage, normalizePrice, normalizeText, normalizeYear } from '../services/normalize.js';
import { BaseScraper } from './base.js';
import { performance } from 'node:perf_hooks';

function normalizeTitle(value?: string | null): string | undefined {
  return normalizeText(value)?.replace(/\s+/g, ' ').replace(/\n/g, ' ').trim();
}

function parseHorsepower(value?: string | null): number | undefined {
  if (!value) return undefined;
  const match = value.match(/(\d+)/);
  return match ? Number(match[1]) : undefined;
}

export function extractComparisMaxPage(html: string): number | undefined {
  const $ = cheerio.load(html);
  const resultData = extractComparisInitialResultData(html);
  const totalPages = Number(resultData?.totalPages);
  if (Number.isInteger(totalPages) && totalPages > 0) return totalPages;

  let maxPage = 0;

  $('[data-css-selector]').each((_, element) => {
    const selector = $(element).attr('data-css-selector') ?? '';
    const match = selector.match(/^pagination-item-(\d+)$/);
    if (match) {
      const page = Number(match[1]);
      if (!Number.isNaN(page) && page > maxPage) maxPage = page;
    }
  });

  $('a[href]').each((_, element) => {
    const href = $(element).attr('href') ?? '';
    let url: URL;
    try {
      url = new URL(href, 'https://www.comparis.ch');
    } catch {
      return;
    }

    const paginationIndex = url.searchParams.get('pagination[page]');
    const pageNumber = url.searchParams.get('page');
    const page = paginationIndex !== null
      ? Number(paginationIndex) + 1
      : Number(pageNumber);
    if (Number.isInteger(page) && page > maxPage) maxPage = page;
  });

  return maxPage > 0 ? maxPage : undefined;
}

export function buildComparisPageUrl(baseUrl: string, pageIndex: number): string {
  const url = new URL(baseUrl);
  url.searchParams.delete('page');
  url.searchParams.delete('pagination[page]');
  url.searchParams.set('pagination[page]', String(pageIndex));
  return url.toString();
}

function extractComparisInitialResultData(html: string) {
  const $ = cheerio.load(html);

  for (const element of $('script').toArray()) {
    const text = $(element).html();
    if (!text || (!text.includes('resultItems') && !text.includes('initialResultData'))) continue;

    try {
      const payload = JSON.parse(text);
      if (payload?.props?.pageProps?.initialResultData
        && typeof payload.props.pageProps.initialResultData === 'object') {
        return payload.props.pageProps.initialResultData as Record<string, unknown>;
      }
      if (Array.isArray(payload.resultItems)) {
        return payload as Record<string, unknown>;
      }
      if (payload?.initialResultData && typeof payload.initialResultData === 'object') {
        return payload.initialResultData as Record<string, unknown>;
      }
    } catch {
      continue;
    }
  }

  return undefined;
}

function extractComparisItemUrlMap(html: string) {
  const $ = cheerio.load(html);
  const urlMap = new Map<number, string>();

  $('script[type="application/ld+json"]').each((_, element) => {
    const raw = $(element).html() ?? '';
    try {
      const payload = JSON.parse(raw);
      if (!Array.isArray(payload.itemListElement)) return;

      for (const item of payload.itemListElement) {
        if (!item || typeof item !== 'object') continue;
        const url = typeof item.url === 'string' ? item.url : undefined;
        if (!url) continue;

        const match = url.match(/(\d+)/);
        const adId = match ? Number(match[1]) : undefined;
        if (!adId || Number.isNaN(adId)) continue;

        const normalizedUrl = url.startsWith('http') ? url : `https://www.comparis.ch${url}`;
        urlMap.set(adId, normalizedUrl);
      }
    } catch {
      // ignore invalid JSON
    }
  });

  return urlMap;
}

export function extractComparisListingUrls(html: string): string[] {
  const $ = cheerio.load(html);
  const urls = new Set<string>();

  $('a[href]').each((_, element) => {
    const href = $(element).attr('href');
    if (!href) return;

    const normalizedUrl = href.startsWith('http')
      ? href
      : `https://www.comparis.ch${href.startsWith('/') ? '' : '/'}${href}`;

    if (normalizedUrl.startsWith('https://www.comparis.ch/carfinder/marktplatz/details/show/')) {
      urls.add(normalizedUrl);
    }
  });

  return Array.from(urls);
}

export function extractComparisAdData(html: string): Record<string, unknown> | undefined {
  const $ = cheerio.load(html);
  const script = $('script#__NEXT_DATA__[type="application/json"]').html();
  if (!script) return undefined;

  try {
    const payload = JSON.parse(script) as Record<string, unknown>;
    const props = payload.props as Record<string, unknown> | undefined;
    const pageProps = props?.pageProps as Record<string, unknown> | undefined;
    const adData = pageProps?.adData;
    return adData && typeof adData === 'object'
      ? adData as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

export function listingFromComparisAdData(adData: Record<string, unknown>, fallbackUrl?: string): Listing | undefined {
  const mainInformation = adData.MainInformation && typeof adData.MainInformation === 'object'
    ? adData.MainInformation as Record<string, unknown>
    : {};
  const overview = adData.Overview && typeof adData.Overview === 'object'
    ? adData.Overview as Record<string, unknown>
    : {};
  const technicalDetails = adData.TechnicalDetails && typeof adData.TechnicalDetails === 'object'
    ? adData.TechnicalDetails as Record<string, unknown>
    : {};
  const priceInformation = adData.PriceInformation && typeof adData.PriceInformation === 'object'
    ? adData.PriceInformation as Record<string, unknown>
    : {};
  const partnerInformation = adData.PartnerInformation && typeof adData.PartnerInformation === 'object'
    ? adData.PartnerInformation as Record<string, unknown>
    : {};
  const contactInformation = adData.ContactInformation && typeof adData.ContactInformation === 'object'
    ? adData.ContactInformation as Record<string, unknown>
    : {};
  const advertiserInformation = contactInformation.AdvertiserInformation && typeof contactInformation.AdvertiserInformation === 'object'
    ? contactInformation.AdvertiserInformation as Record<string, unknown>
    : {};

  const make = normalizeText(typeof mainInformation.MakeLabel === 'string' ? mainInformation.MakeLabel : undefined);
  const model = normalizeText(typeof mainInformation.ModelGroupLabel === 'string'
    ? mainInformation.ModelGroupLabel
    : typeof mainInformation.ModelLabel === 'string'
      ? mainInformation.ModelLabel
      : undefined);
  const type = normalizeText(typeof mainInformation.TypeText === 'string' ? mainInformation.TypeText : undefined);
  let title = normalizeTitle(typeof adData.OriginalTitle === 'string' ? adData.OriginalTitle : undefined);
  if (!title) {
    title = type && make && !type.toLowerCase().startsWith(make.toLowerCase())
      ? `${make} ${type}`
      : type ?? (make && model ? `${make} ${model}` : undefined);
  }

  const sharingUrl = normalizeText(typeof adData.SharingUrl === 'string' ? adData.SharingUrl : undefined);
  const url = sharingUrl ?? fallbackUrl;
  if (!url) return undefined;

  return {
    title: title ?? 'Untitled listing',
    url,
    source: 'comparis',
    scrapedAt: new Date().toISOString(),
    priceChf: typeof priceInformation.Price === 'number'
      ? priceInformation.Price
      : normalizePrice(typeof priceInformation.PriceText === 'string' ? priceInformation.PriceText : undefined),
    mileageKm: typeof mainInformation.Mileage === 'number'
      ? mainInformation.Mileage
      : normalizeMileage(typeof mainInformation.MileageText === 'string' ? mainInformation.MileageText : undefined),
    year: normalizeYear(typeof mainInformation.FirstRegistrationDateText === 'string'
      ? mainInformation.FirstRegistrationDateText
      : undefined),
    transmission: normalizeText(typeof overview.Transmission === 'string'
      ? overview.Transmission
      : typeof technicalDetails.Transmission === 'string'
        ? technicalDetails.Transmission
        : undefined),
    horsepower: parseHorsepower(typeof overview.EngineInfo === 'string' ? overview.EngineInfo : undefined),
    fuelType: normalizeText(typeof overview.FuelType === 'string' ? overview.FuelType : undefined),
    location: normalizeText(typeof advertiserInformation.ZipAndCity === 'string'
      ? advertiserInformation.ZipAndCity
      : undefined),
    partnerName: normalizeText(typeof partnerInformation.Name === 'string'
      ? partnerInformation.Name
      : undefined),
    partnerUrl: normalizeText(typeof partnerInformation.PartnerUrl === 'string'
      ? partnerInformation.PartnerUrl
      : typeof partnerInformation.Url === 'string'
        ? partnerInformation.Url
        : typeof adData.PartnerUrl === 'string'
          ? adData.PartnerUrl
          : undefined),
    make,
    model,
    type,
    vehicleType: undefined,
    bodyType: normalizeText(typeof overview.BodyType === 'string' ? overview.BodyType : undefined) ?? null,
    marketPrice: typeof priceInformation.MarketPrice === 'number' ? priceInformation.MarketPrice : undefined,
    currency: typeof priceInformation.FinancingCurrencyText === 'string'
      ? priceInformation.FinancingCurrencyText
      : 'CHF',
    comparisRating: adData.ComparisRatingInformation && typeof adData.ComparisRatingInformation === 'object'
      && typeof (adData.ComparisRatingInformation as Record<string, unknown>).ComparisRating === 'number'
      ? (adData.ComparisRatingInformation as Record<string, unknown>).ComparisRating as number
      : undefined,
    imageUrl: Array.isArray(adData.ImageUrls) && typeof adData.ImageUrls[0] === 'string'
      ? adData.ImageUrls[0]
      : undefined,
    advertiserName: normalizeText(typeof advertiserInformation.Name === 'string'
      ? advertiserInformation.Name
      : undefined),
    advertiserStreet: typeof advertiserInformation.Street === 'string'
      ? advertiserInformation.Street
      : null,
    advertiserZipAndCity: normalizeText(typeof advertiserInformation.ZipAndCity === 'string'
      ? advertiserInformation.ZipAndCity
      : undefined),
    advertiserPhone: normalizeText(typeof advertiserInformation.Phone === 'string'
      ? advertiserInformation.Phone
      : undefined),
    createDate: typeof mainInformation.CreateDate === 'string'
      ? mainInformation.CreateDate
      : typeof adData.CreateDate === 'string'
        ? adData.CreateDate
        : undefined,
    priceHistory: [],
  };
}

export function extractComparisListings(html: string): Listing[] {
  const listings: Listing[] = [];
  const resultData = extractComparisInitialResultData(html);
  const itemUrlMap = extractComparisItemUrlMap(html);

  if (resultData) {
    const resultItems = resultData.resultItems;
    if (Array.isArray(resultItems)) {
      for (const item of resultItems) {
        if (!item || typeof item !== 'object') continue;

        const adId = typeof item.AdID === 'number' ? item.AdID : undefined;
        const url = itemUrlMap.get(adId ?? NaN) ?? (adId ? `https://www.comparis.ch/carfinder/marktplatz/details/show/${adId}` : undefined);
        const make = normalizeText(typeof item.Make === 'string' ? item.Make : undefined);
        const model = normalizeText(typeof item.Model === 'string' ? item.Model : undefined);
        const type = normalizeText(typeof item.Type === 'string' ? item.Type : undefined);
        const partnerName = normalizeText(typeof item.PartnerName === 'string' ? item.PartnerName : undefined);
        const partnerUrl = normalizeText(typeof item.PartnerUrl === 'string'
          ? item.PartnerUrl
          : typeof item.PartnerURL === 'string'
            ? item.PartnerURL
            : undefined);
        const specifications = item.Specifications && typeof item.Specifications === 'object' ? item.Specifications as Record<string, unknown> : {};

        let title = type;
        if (title && make && !title.toLowerCase().startsWith(make.toLowerCase())) {
          title = `${make} ${title}`;
        }
        if (!title && make && model) {
          title = `${make} ${model}`;
        }

        const priceChf = typeof item.Price === 'number' ? item.Price : normalizePrice(typeof item.Price === 'string' ? item.Price : undefined);
        const mileageKm = normalizeMileage(typeof specifications.Mileage === 'string' ? specifications.Mileage : undefined);
        const year = normalizeYear(typeof specifications.MatriculationDate === 'string' ? specifications.MatriculationDate : undefined);
        const transmission = normalizeText(typeof specifications.Transmission === 'string' ? specifications.Transmission : undefined);
        const horsepower = parseHorsepower(typeof specifications.Power === 'string' ? specifications.Power : undefined);
        const fuelType = normalizeText(typeof specifications.FuelType === 'string' ? specifications.FuelType : undefined);
        const location = normalizeText(typeof specifications.Location === 'string' ? specifications.Location : undefined);

        listings.push({
          title: title ?? 'Untitled listing',
          url: url ?? 'https://www.comparis.ch',
          source: 'comparis',
          scrapedAt: new Date().toISOString(),
          priceChf,
          mileageKm,
          year,
          transmission,
          horsepower,
          fuelType,
          location,
          partnerName,
          partnerUrl,
          make,
          model,
          type,
          vehicleType: normalizeText(typeof item.VehicleType === 'string' ? item.VehicleType : undefined),
          bodyType: item.BodyType === null ? null : normalizeText(typeof item.BodyType === 'string' ? item.BodyType : undefined),
          marketPrice: typeof item.MarketPrice === 'number' ? item.MarketPrice : undefined,
          currency: typeof item.Currency === 'string' ? item.Currency : undefined,
          comparisRating: typeof item.ComparisRating === 'number' ? item.ComparisRating : undefined,
          imageUrl: normalizeText(typeof item.ImageUrl === 'string' ? item.ImageUrl : undefined),
          desktopImageUrl: normalizeText(typeof item.DesktopImageUrl === 'string' ? item.DesktopImageUrl : undefined),
          mobileImageUrl: normalizeText(typeof item.MobileImageUrl === 'string' ? item.MobileImageUrl : undefined),
          priceDevelopmentDirection: typeof item.PriceDevelopmentDirection === 'number' ? item.PriceDevelopmentDirection : undefined,
          advertiserName: normalizeText(typeof item.ContactInformation?.AdvertiserInformation?.Name === 'string' ? item.ContactInformation.AdvertiserInformation.Name : undefined),
          advertiserStreet: item.ContactInformation?.AdvertiserInformation?.Street ?? null,
          advertiserZipAndCity: normalizeText(typeof item.ContactInformation?.AdvertiserInformation?.ZipAndCity === 'string' ? item.ContactInformation.AdvertiserInformation.ZipAndCity : undefined),
          advertiserPhone: normalizeText(typeof item.ContactInformation?.AdvertiserInformation?.Phone === 'string' ? item.ContactInformation.AdvertiserInformation.Phone : undefined),
          createDate: typeof item.CreateDate === 'string' ? item.CreateDate : undefined,
          priceHistory: [],
        });
      }
    }
  }

  if (listings.length > 0) {
    return listings;
  }

  const $ = cheerio.load(html);
  const detailRows = $('div').toArray().filter((element) => {
    const text = normalizeText($(element).text());
    return !!text && /CHF\s*\d[\d'\.\s]*/.test(text);
  });

  const seenUrls = new Set<string>();
  const cards = $('script[type="application/ld+json"]')
    .map((_, element) => {
      const raw = $(element).html() ?? '';
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })
    .get()
    .filter((value): value is Record<string, unknown> => Boolean(value));

  for (const payload of cards) {
    const itemList = payload.itemListElement;
    if (!Array.isArray(itemList)) continue;

    for (const item of itemList) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as Record<string, unknown>;
      const url = typeof candidate.url === 'string' ? candidate.url : undefined;
      const name = typeof candidate.name === 'string' ? candidate.name : undefined;
      if (!url || !name) continue;

      const normalizedUrl = url.startsWith('http') ? url : `https://www.comparis.ch${url}`;
      if (seenUrls.has(normalizedUrl)) continue;
      seenUrls.add(normalizedUrl);

      listings.push({
        title: normalizeTitle(name) ?? 'Untitled listing',
        url: normalizedUrl,
        source: 'comparis',
        scrapedAt: new Date().toISOString(),
        priceHistory: [],
      });
    }
  }

  for (const row of detailRows) {
    const rowText = normalizeText($(row).text()) ?? '';
    const priceMatch = rowText.match(/CHF\s*([\d'\.]+)/i);
    const mileageMatch = rowText.match(/([\d\.]+)\s*km/i);
    const yearMatch = rowText.match(/(\d{2}\.\d{4})/);
    const transmissionMatch = rowText.match(/(Schaltgetriebe|Automatik|Tiptronic|DSG)/i);
    const horsepowerMatch = rowText.match(/(\d+)\s*PS/i);
    const fuelMatch = rowText.match(/(Diesel|Benzin|Hybrid|Elektro|Benzin\/Diesel|Gas)/i);
    const locationMatch = rowText.match(/\b(\d{4}\s*\(VS\)|\d{4}\s*\(ZH\)|\d{4}\s*\(BE\)|[A-Za-zÄÖÜäöüéèêàùûç\- ]+)\b/i);

    const price = priceMatch ? normalizePrice(priceMatch[1]) : undefined;
    const mileage = mileageMatch ? normalizeMileage(mileageMatch[1]) : undefined;
    const year = yearMatch ? normalizeYear(yearMatch[1]) : undefined;
    const transmission = transmissionMatch ? normalizeText(transmissionMatch[1]) : undefined;
    const horsepower = horsepowerMatch ? parseHorsepower(horsepowerMatch[1]) : undefined;
    const fuelType = fuelMatch ? normalizeText(fuelMatch[1]) : undefined;
    const location = locationMatch ? normalizeText(locationMatch[1]) : undefined;

    const anchor = $(row).find('a').first();
    const title = normalizeTitle(anchor.attr('title') ?? anchor.text() ?? undefined);
    const url = anchor.attr('href');
    if (!title && !url) continue;

    const normalizedUrl = url?.startsWith('http') ? url : url ? `https://www.comparis.ch${url}` : undefined;
    const index = listings.findIndex((listing) => normalizedUrl && listing.url === normalizedUrl);
    if (index >= 0) {
      listings[index] = {
        ...listings[index],
        title: title ?? listings[index].title,
        priceChf: price ?? listings[index].priceChf,
        mileageKm: mileage ?? listings[index].mileageKm,
        year: year ?? listings[index].year,
        transmission: transmission ?? listings[index].transmission,
        horsepower: horsepower ?? listings[index].horsepower,
        fuelType: fuelType ?? listings[index].fuelType,
        location: location ?? listings[index].location,
      };
    }
  }

  return listings;
}

export class ComparisScraper extends BaseScraper {
  constructor(
    private readonly targetUrl: string,
    private readonly modelName: string,
  ) {
    super();
  }

  async run(): Promise<Listing[]> {
    const runStartedAt = performance.now();
    try {
      const initStartedAt = performance.now();
      await this.init();
      console.log(`[timing] comparis browser init=${(performance.now() - initStartedAt).toFixed(0)}ms`);

      const baseUrl = this.targetUrl;
      if (!this.page) throw new Error('Playwright page was not initialized.');

      const firstPageStartedAt = performance.now();
      const firstPageResponse = await this.page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: env.timeoutMs });
      console.log(`[scraper] comparis status=${firstPageResponse?.status() ?? 'unknown'} url=${firstPageResponse?.url().substring(0, 50) ?? this.page.url()}`);
      console.log(`[scraper] comparis content-type=${firstPageResponse?.headers()['content-type'] ?? 'unknown'}`);
      if (!firstPageResponse || firstPageResponse.status() < 200 || firstPageResponse.status() >= 300) {
        throw new Error(`Comparis search request failed with status ${firstPageResponse?.status() ?? 'unknown'}.`);
      }

      try {
        const consentButton = this.page.locator('button, [role="button"], a').filter({ hasText: "I Accept" }).first();
        if (await consentButton.count()) {
          await consentButton.click({ timeout: 5000 });
          await this.page.waitForTimeout(1500);
          console.log('[scraper] accepted comparis cookie banner');
        }
      } catch (error) {
        console.warn('[scraper] cookie banner interaction skipped', error);
      }

      await this.waitForPageLoad();
      await this.delay();

      const firstPageHtml = await this.page.content();
      const maxPage = extractComparisMaxPage(firstPageHtml);
      if (maxPage === undefined) {
        throw new Error('Could not determine the Comparis result page count; refusing to save an incomplete crawl.');
      }
      console.log(`[scraper] comparis detected totalPages=${maxPage}`);
      console.log(`[timing] comparis first search page=${(performance.now() - firstPageStartedAt).toFixed(0)}ms`);

      const listingUrls = new Set<string>();
      const paginationStartedAt = performance.now();
      const firstPageUrls = extractComparisListingUrls(firstPageHtml);
      if (firstPageUrls.length === 0) {
        throw new Error('Comparis search page contained no listing links; refusing to save an incomplete crawl.');
      }
      for (const url of firstPageUrls) listingUrls.add(url);
      console.log(`[timing] comparis search page 1/${maxPage} links=${firstPageUrls.length}`);

      for (let pageIndex = 1; pageIndex < maxPage; pageIndex += 1) {
        const pageUrl = buildComparisPageUrl(baseUrl, pageIndex);
        const pageStartedAt = performance.now();
        console.log(`[scraper] comparis fetching page ${pageIndex + 1}/${maxPage}: ${pageUrl}`);

        const response = await this.page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: env.timeoutMs });
        console.log(`[scraper] comparis status=${response?.status() ?? 'unknown'} url=${response?.url().substring(0, 50) ?? this.page.url()}`);
        if (!response || response.status() < 200 || response.status() >= 300) {
          throw new Error(`Comparis results page ${pageIndex + 1} failed with status ${response?.status() ?? 'unknown'}.`);
        }

        await this.waitForPageLoad();
        await this.delay();

        const html = await this.page.content();
        const pageUrls = extractComparisListingUrls(html);
        const previousCount = listingUrls.size;
        for (const url of pageUrls) listingUrls.add(url);
        const newLinkCount = listingUrls.size - previousCount;
        console.log(`[timing] comparis search page ${pageIndex + 1}/${maxPage} links=${pageUrls.length} new=${newLinkCount} duration=${(performance.now() - pageStartedAt).toFixed(0)}ms`);
        if (pageUrls.length === 0 || newLinkCount === 0) {
          throw new Error(`Comparis results page ${pageIndex + 1} produced no new listing links; refusing to save an incomplete crawl.`);
        }
      }

      console.log(`[scraper] comparis found ${listingUrls.size} unique listing URLs`);
      console.log(`[timing] comparis pagination/link collection=${(performance.now() - paginationStartedAt).toFixed(0)}ms`);

      const allListings: Listing[] = [];
      const detailStartedAt = performance.now();
      let slowestDetailMs = 0;
      let slowestDetailUrl = '';
      for (const [index, listingUrl] of Array.from(listingUrls).entries()) {
        const listingStartedAt = performance.now();
        console.log(`[scraper] comparis fetching listing ${index + 1}/${listingUrls.size}: ${listingUrl}`);
        const response = await this.page.goto(listingUrl, { waitUntil: 'domcontentloaded', timeout: env.timeoutMs });
        console.log(`[scraper] comparis listing status=${response?.status() ?? 'unknown'} url=${this.page.url()}`);
        if (!response || response.status() < 200 || response.status() >= 300) {
          throw new Error(`Comparis detail page failed with status ${response?.status() ?? 'unknown'}: ${listingUrl}`);
        }

        await this.waitForPageLoad();
        await this.delay();

        const html = await this.page.content();
        const adData = extractComparisAdData(html);
        if (!adData) throw new Error(`Comparis detail page is missing __NEXT_DATA__.adData: ${listingUrl}`);

        const listing = listingFromComparisAdData(adData, listingUrl);
        if (!listing) throw new Error(`Could not map Comparis detail data to a listing: ${listingUrl}`);
        if (!listing.partnerUrl) throw new Error(`Comparis detail data is missing partnerUrl: ${listingUrl}`);
        allListings.push(listing);

        const listingDuration = performance.now() - listingStartedAt;
        if (listingDuration > slowestDetailMs) {
          slowestDetailMs = listingDuration;
          slowestDetailUrl = listingUrl;
        }
        console.log(`[timing] comparis detail ${index + 1}/${listingUrls.size}=${listingDuration.toFixed(0)}ms`);
      }

      const detailDuration = performance.now() - detailStartedAt;
      console.log(`[timing] comparis detail scraping=${detailDuration.toFixed(0)}ms average=${(detailDuration / allListings.length).toFixed(0)}ms slowest=${slowestDetailMs.toFixed(0)}ms (${slowestDetailUrl})`);
      return allListings;
    } finally {
      await this.close();
      console.log(`[timing] comparis model=${this.modelName} total=${(performance.now() - runStartedAt).toFixed(0)}ms`);
    }
  }
}
