import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Floor, InfoRow, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';

/**
 * "Demo souq": shows details on every block (plan 02).
 *   - Named walkways with details (Palm Promenade, Lantern Lane, Spice Alley, Gallery Walk): visitors can tap
 *     them, and directions say "Walk 30 m along Palm Promenade".
 *   - A fountain and a sculpture (obstacles) with a description and a photo, tappable as info.
 *   - The north escalator is closed with a notice, so routes go around it via the west escalator.
 *   - Shops with opening hours, phone and a link; an ATM marker with extra details.
 * Layout only; every name is made up.
 */
const W = 44, H = 30;

const CATS = [
  { name: 'Food & drink', color: '#e0a23b' },
  { name: 'Shops', color: '#5b8def' },
  { name: 'Culture', color: '#d65db1' },
  { name: 'Services', color: '#4fb3a9' },
];

const hours = (open: string, extra: InfoRow[] = []): InfoRow[] => [{ label: 'Opening hours', value: open }, ...extra];

export function demoSouq(): MapData {
  const cats = CATS.map((c) => ({ ...c, id: randomUUID() }));
  const cat = (n: string) => cats.find((c) => c.name === n)!.id;
  const floors: Floor[] = [
    { id: randomUUID(), name: 'G · Souq', level: 0, gridW: W, gridH: H, visible: true },
    { id: randomUUID(), name: '1F · Gallery', level: 1, gridW: W, gridH: H, visible: true },
  ];
  const [g, f1] = floors;
  const blocks: Block[] = [];
  const add = (floor: Floor, type: BlockType, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) => {
    const b: Block = { id: randomUUID(), floorId: floor.id, type, x, y, w, h, ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra };
    blocks.push(b);
    return b;
  };
  const shop = (floor: Floor, c: string, label: string, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) =>
    add(floor, 'room', x, y, w, h, { label, categoryId: cat(c), color: CATS.find((k) => k.name === c)!.color, height: 3.5, ...extra });

  // ── Walkways with names and details.
  add(g, 'walkway', 0, 13, W, 5, {
    label: 'Palm Promenade', color: '#e3d5b8',
    description: 'The souq\'s main street, shaded by date palms, with the Lantern Fountain at its heart.',
    info: [{ label: 'Length', value: '44 m, east to west' }],
  });
  add(g, 'walkway', 19, 0, 6, 13, {
    label: 'Lantern Lane', color: '#e3d5b8',
    description: 'A narrow lane of brass lanterns and lamp makers, leading to the north gate.',
  });
  add(g, 'walkway', 29, 18, 5, 12, {
    label: 'Spice Alley', color: '#e3d5b8',
    description: 'Spice and perfume stalls; follow it south for the east stairs.',
    notice: 'Busy on Friday evenings',
  });
  add(f1, 'walkway', 0, 13, W, 5, {
    label: 'Gallery Walk', color: '#ddd6ca',
    description: 'An open gallery above the promenade, with rotating art from local studios.',
  });
  add(f1, 'walkway', 29, 18, 5, 12, { label: 'Stair hall', color: '#ddd6ca' });

  // ── Floor links: the north escalator is closed, so routes use the west escalator or the stairs.
  const west = randomUUID(), north = randomUUID(), stairs = randomUUID();
  for (const fl of floors) {
    add(fl, 'escalator', 3, 14, 2, 3, { label: 'West escalator', linkId: west });
    add(fl, 'escalator', 37, 14, 2, 3, {
      label: 'North escalator', linkId: north, closed: true, notice: 'Closed for maintenance until 20 Dec',
    });
    add(fl, 'stairs', 30, 27, 3, 3, { label: 'East stairs', linkId: stairs, notice: 'Narrow: with a stroller, take the west escalator' });
  }

  // ── G: the fountain sits in the promenade; people walk around it.
  add(g, 'obstacle', 19, 14, 6, 3, {
    label: 'Lantern Fountain', shape: 'oval', height: 0.9, color: '#6aa6c8',
    description: 'A tiled fountain lit by forty brass lanterns after sunset.',
    info: [{ label: 'Light show', value: 'Every hour from 18:00' }],
  });

  // North side of the promenade (west and east of Lantern Lane).
  shop(g, 'Food & drink', 'Saffron Café', 1, 6, 6, 7, {
    brand: 'Saffron', description: 'Cardamom coffee, karak and fresh pastries.',
    info: hours('07:00–23:00', [{ label: 'Phone', value: '+974 4000 0101' }]), url: 'https://example.com/saffron-menu',
  });
  shop(g, 'Shops', 'Lamp Makers', 7, 6, 6, 7, {
    description: 'Hand-pierced brass and copper lanterns, made in the workshop at the back.',
    info: hours('10:00–22:00'),
  });
  shop(g, 'Shops', 'Oud & Amber', 13, 6, 6, 7, {
    description: 'Oud oils and bakhoor, blended to order.', notice: 'Opens 22 Dec',
  });
  shop(g, 'Shops', 'Textile House', 25, 6, 6, 7, {
    description: 'Silks, cottons and hand-embroidered shawls.', info: hours('10:00–22:00', [{ label: 'Tailoring', value: 'Ready in 3 days' }]),
  });
  shop(g, 'Food & drink', 'Date Merchant', 31, 6, 6, 7, {
    description: 'Twenty kinds of dates, stuffed and plain, by the box.', info: hours('09:00–23:00'),
  });
  shop(g, 'Culture', 'Calligraphy Studio', 37, 6, 6, 7, {
    description: 'Watch the artists work, or book a one-hour lesson.',
    info: hours('16:00–22:00', [{ label: 'Lessons', value: 'Book at the studio' }]),
  });

  // South side.
  shop(g, 'Food & drink', 'Grill House', 1, 18, 7, 6, {
    description: 'Charcoal grills and mezze.', info: hours('12:00–00:00', [{ label: 'Phone', value: '+974 4000 0202' }]),
    url: 'https://example.com/grill-house',
  });
  shop(g, 'Shops', 'Pottery Corner', 8, 18, 7, 6, { description: 'Glazed bowls, tiles and planters.', info: hours('10:00–22:00') });
  shop(g, 'Shops', 'Gold Souq', 15, 18, 7, 6, {
    description: 'Twelve goldsmiths under one roof.', info: hours('10:00–13:00 and 16:00–22:00'),
  });
  shop(g, 'Food & drink', 'Spice Bazaar', 22, 18, 7, 6, { description: 'Za\'atar, sumac and saffron by weight.' });
  shop(g, 'Shops', 'Perfume Hall', 34, 18, 9, 6, { description: 'Attars from across the region.', info: hours('10:00–23:00') });
  shop(g, 'Services', 'Restrooms', 22, 24, 7, 6, { height: 3, info: [{ label: 'Accessible', value: 'Yes, and a baby changing room' }] });
  shop(g, 'Services', 'Prayer Room', 34, 24, 9, 6, { height: 3 });

  // Markers: places without a block.
  add(g, 'marker', 21, 1, 1, 1, {
    label: 'North gate', categoryId: cat('Services'), description: 'Main entrance from the car park.',
    info: [{ label: 'Parking', value: '400 spaces, free for 3 hours' }],
  });
  add(g, 'marker', 27, 17, 1, 1, {
    label: 'ATM', categoryId: cat('Services'), description: 'Cash machine next to the fountain.',
    info: [{ label: 'Open', value: '24 hours' }, { label: 'Cards', value: 'Visa, Mastercard, local debit' }, { label: 'Currency', value: 'QAR and USD' }],
  });
  add(g, 'marker', 16, 17, 1, 1, {
    label: 'Info point', categoryId: cat('Services'), description: 'Maps, lost and found, wheelchair and stroller hire.',
    info: hours('10:00–23:00'),
  });

  // ── 1F: galleries north, cafés and a terrace south.
  shop(f1, 'Culture', 'Falcon Gallery', 1, 6, 12, 7, {
    description: 'Paintings and photography from local artists; new show every month.',
    info: hours('10:00–22:00', [{ label: 'Entry', value: 'Free' }]), url: 'https://example.com/falcon-gallery',
  });
  shop(f1, 'Culture', 'Craft Workshop', 13, 6, 12, 7, {
    description: 'Weekend workshops in weaving, pottery and calligraphy.', info: [{ label: 'Workshops', value: 'Fri and Sat, 16:00' }],
  });
  shop(f1, 'Food & drink', 'Rooftop Terrace', 25, 6, 18, 7, {
    brand: 'Terrace', description: 'Mint lemonade and shisha with a view over the promenade.',
    info: hours('16:00–01:00', [{ label: 'Bookings', value: 'Groups of 6 or more' }]), url: 'https://example.com/terrace',
  });
  shop(f1, 'Food & drink', 'Tea Room', 1, 18, 10, 6, { description: 'Twelve teas, brewed at your table.', info: hours('09:00–23:00') });
  shop(f1, 'Shops', 'Book Nook', 11, 18, 9, 6, { description: 'Arabic and English books, maps and postcards.' });
  add(f1, 'obstacle', 21, 14, 2, 2, {
    label: 'Falcon sculpture', shape: 'oval', height: 2.4, color: '#8a7f6e',
    description: 'A bronze falcon in flight, cast in 2019 for the souq\'s reopening.',
  });

  // Screens: one at each end of the promenade (G) and one on the gallery (1F).
  add(g, 'kiosk', 42, 15, 1, 1, { label: 'Screen G-1' });
  add(g, 'kiosk', 21, 11, 1, 1, { label: 'Screen G-2' });
  add(f1, 'kiosk', 1, 15, 1, 1, { label: 'Screen 1F-1' });

  return {
    id: randomUUID(), name: 'Demo souq',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 5, categories: cats },
    floors, blocks,
  };
}
