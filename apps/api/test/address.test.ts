import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { closeAll } from '../src/core/db.js';
import { parse, shape, shapeAreas } from '../src/core/address.js';

// Address confirmation. Esri is replaced with a fake reply, so nothing here talks to Esri.
let app: FastifyInstance;
let cookie = '';
const realFetch = globalThis.fetch;
let asked = '';
function esriReplies(texts: string[] | 'down') {
  globalThis.fetch = vi.fn(async (url: any, init?: any) => {
    if (String(url).startsWith('https://geocode.arcgis.com/')) {
      asked = String(url);
      if (texts === 'down') throw new Error('offline');
      return new Response(JSON.stringify({ suggestions: texts.map((text) => ({ text })) }), { status: 200 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
}

beforeAll(async () => {
  app = await buildServer();
  const r = await app.inject({ method: 'POST', url: '/api/dev/login', remoteAddress: '127.0.0.1' });
  cookie = String(r.headers['set-cookie']).split(';')[0];
});
afterEach(() => { globalThis.fetch = realFetch; });
afterAll(async () => { await app.close(); await closeAll(); });

describe('address lookup', () => {
  it('needs you to be signed in', async () => {
    esriReplies([]);
    expect((await app.inject({ method: 'POST', url: '/api/address', payload: { q: '10 smith st' } })).statusCode).toBe(401);
    expect(asked).toBe('');
  });

  it('gives tidy Australian addresses, keeping the unit typed', async () => {
    esriReplies(['10 Smith St, Richmond, Victoria, 3121, AUS', '10 Smith St, Collingwood, Victoria, 3066, AUS', '12 Smith St, Fitzroy, Victoria, 3065, AUS']);
    const r = await app.inject({ method: 'POST', url: '/api/address', payload: { q: '3/10 smith st' }, headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().options.map((o: { label: string }) => o.label)).toEqual(['3/10 Smith St, Richmond VIC 3121', '3/10 Smith St, Collingwood VIC 3066']);
    // Only the street words go to Esri (the unit stays here).
    expect(new URL(asked).searchParams.get('text')).toBe('10 smith st');
  });

  it('says so when the lookup is down, so the page can keep what was typed', async () => {
    esriReplies('down');
    expect((await app.inject({ method: 'POST', url: '/api/address', payload: { q: '10 smith st' }, headers: { cookie } })).statusCode).toBe(503);
  });

  it('ignores very short searches', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/address', payload: { q: '10' }, headers: { cookie } })).statusCode).toBe(400);
  });

  it('finds suburbs and postcodes when asked for areas', async () => {
    esriReplies(['Newtown, Sydney, New South Wales, AUS', 'Newtown, Geelong, Victoria, AUS', 'Newtown, New South Wales, AUS']);
    const r = await app.inject({ method: 'POST', url: '/api/address', payload: { q: 'newtown', areas: true }, headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().options.map((o: { label: string }) => o.label)).toEqual(['Newtown NSW', 'Newtown VIC']);
    expect(new URL(asked).searchParams.get('category')).toBe('Postal,Populated Place');
    expect(shapeAreas(['2204, Marrickville, Sydney, New South Wales, AUS', '2204, Sydney, New South Wales, AUS']).map((o) => o.label)).toEqual(['Marrickville NSW 2204', '2204 NSW']);
  });

  it('finds a picked suburb\'s postcode', async () => {
    globalThis.fetch = vi.fn(async (url: any, init?: any) => {
      const u = String(url);
      if (u.includes('/findAddressCandidates')) { asked = u; return new Response(JSON.stringify({ candidates: [{ location: { x: 144.35, y: -38.15 } }] }), { status: 200 }); }
      if (u.includes('/reverseGeocode')) return new Response(JSON.stringify({ address: { Postal: '3220' } }), { status: 200 });
      return realFetch(url, init);
    }) as typeof fetch;
    const r = await app.inject({ method: 'POST', url: '/api/address/postcode', payload: { place: 'Newtown, Geelong, Victoria', key: 'k1' }, headers: { cookie } });
    expect(r.json()).toEqual({ postcode: '3220' });
    expect(new URL(asked).searchParams.get('magicKey')).toBe('k1');
    expect((await app.inject({ method: 'POST', url: '/api/address/postcode', payload: { place: 'Newtown' } })).statusCode).toBe(401);
    expect(shapeAreas(['Newtown, Geelong, Victoria, AUS'], ['k1'])[0]).toEqual({ label: 'Newtown VIC', main: 'Newtown VIC', sub: 'Geelong VIC', place: 'Newtown, Geelong, Victoria', key: 'k1' });
  });

  it('reads units and lot numbers', () => {
    expect(parse('Unit 4, 22 King Rd')).toEqual({ unit: '4', num: '22', rest: 'King Rd' });
    expect(parse('Lot 12 Ridge Way')).toEqual({ unit: '', num: 'Lot 12', rest: 'Ridge Way' });
    expect(shape(['Ridge Way, Box Hill, Victoria, 3128, AUS'], parse('Lot 12 Ridge Way'))[0].label).toBe('Lot 12 Ridge Way, Box Hill VIC 3128');
  });
});
