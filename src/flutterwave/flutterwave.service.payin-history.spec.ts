import { HttpException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { FlutterwaveService } from './flutterwave.service';

function daysBetween(a: string, b: string): number {
  return (
    (new Date(`${b}T00:00:00.000Z`).getTime() -
      new Date(`${a}T00:00:00.000Z`).getTime()) /
    86_400_000
  );
}

function buildService(handler: (url: string, config: any) => any) {
  const service: any = Object.create(FlutterwaveService.prototype);
  service.fwSecret = 'test-secret';
  service.fwBaseUrlV3 = 'https://api.flutterwave.com/v3';
  service.logger = {
    error: jest.fn(),
    warn: jest.fn(),
    log: jest.fn(),
  };
  service.http = { get: jest.fn(handler) };
  service.payinAggregateCache = new Map();
  return service;
}

describe('FlutterwaveService.listPayinTransactions — plages > 31 jours', () => {
  it('découpe une plage de 24 mois en fenêtres de 31 jours maximum', async () => {
    const calls: any[] = [];
    const service = buildService((_url, config) => {
      calls.push(config.params);
      return of({
        data: {
          status: 'success',
          data: [],
          meta: { page_info: { total: 0, total_pages: 0 } },
        },
      });
    });

    const result = await service.listPayinTransactions('CM', {
      page: 1,
      from: '2024-12-21',
      to: '2026-12-21',
    });

    expect(result.data).toEqual([]);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls[0].from).toBe('2024-12-21');
    expect(calls[calls.length - 1].to).toBe('2026-12-21');
    for (const params of calls) {
      expect(daysBetween(params.from, params.to)).toBeLessThanOrEqual(31);
      expect(params.per_page).toBe(100);
    }
    for (let i = 1; i < calls.length; i += 1) {
      const prevEnd = new Date(`${calls[i - 1].to}T00:00:00.000Z`);
      prevEnd.setUTCDate(prevEnd.getUTCDate() + 1);
      expect(calls[i].from).toBe(prevEnd.toISOString().split('T')[0]);
    }
  });

  it('fusionne, déduplique, trie et pagine les transactions agrégées', async () => {
    const calls: any[] = [];
    const service = buildService((_url, config) => {
      calls.push(config.params);
      const isFirstWindow = config.params.from === '2026-01-01';
      const data = isFirstWindow
        ? Array.from({ length: 6 }, (_, i) => ({
            id: i + 1,
            created_at: `2026-01-0${i + 1}T10:00:00.000Z`,
          }))
        : Array.from({ length: 6 }, (_, i) => ({
            id: i + 7,
            created_at: `2026-02-0${i + 1}T10:00:00.000Z`,
          }));
      return of({
        data: {
          status: 'success',
          data,
          meta: { page_info: { total: data.length, total_pages: 1 } },
        },
      });
    });

    const page1 = await service.listPayinTransactions('CM', {
      page: 1,
      from: '2026-01-01',
      to: '2026-03-01',
    });
    expect(page1.meta.page_info.total).toBe(12);
    expect(page1.meta.page_info.total_pages).toBe(2);
    expect(page1.data).toHaveLength(10);
    expect(page1.data[0].id).toBe(12);
    expect(page1.data[9].id).toBe(3);

    const callsAfterPage1 = calls.length;
    const page2 = await service.listPayinTransactions('CM', {
      page: 2,
      from: '2026-01-01',
      to: '2026-03-01',
    });
    // Cache : la page 2 ne rappelle pas Flutterwave.
    expect(calls.length).toBe(callsAfterPage1);
    expect(page2.data.map((tx: any) => tx.id)).toEqual([2, 1]);
  });

  it('conserve le comportement direct pour une plage <= 31 jours', async () => {
    const calls: any[] = [];
    const upstream = {
      status: 'success',
      data: [{ id: 1 }],
      meta: { page_info: { total: 1, current_page: 2, total_pages: 1 } },
    };
    const service = buildService((_url, config) => {
      calls.push(config.params);
      return of({ data: upstream });
    });

    const result = await service.listPayinTransactions('NG', {
      page: 2,
      from: '2026-12-01',
      to: '2026-12-20',
    });

    expect(result).toBe(upstream);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      page: 2,
      from: '2026-12-01',
      to: '2026-12-20',
    });
    expect(calls[0].per_page).toBeUndefined();
  });

  it('propage une erreur Flutterwave sanitizée', async () => {
    const service = buildService(() =>
      throwError(() => ({
        response: {
          status: 400,
          data: { message: 'Date range cannot exceed 31 days.' },
        },
        message: 'Request failed with status code 400',
      })),
    );

    await expect(
      service.listPayinTransactions('CM', {
        page: 1,
        from: '2026-12-01',
        to: '2026-12-20',
      }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(service.logger.error).toHaveBeenCalled();
  });
});
