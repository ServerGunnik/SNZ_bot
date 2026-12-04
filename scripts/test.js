// Test dymny bota bez łączenia z Discordem: ładowanie plików, komendy, konfiguracja,
// karty, formularze (limity Discorda) oraz kluczowe przepływy na atrapach.
// Uruchomienie: npm test
process.env.SNZ_DB_PATH = ':memory:';
process.env.ROLA_STAFF = 'STAFF';
process.env.ROLA_ZWERYFIKOWANY = 'ZWER';
process.env.KANAL_LOGI = 'LOGI';
process.env.KANAL_HISTORIA_TICKETOW = 'HIST';
process.env.KANAL_LISTY_GONCZE = 'LG';
process.env.KANAL_POWITANIA = 'POW';
process.env.ROLA_LIDER = 'LIDER';
process.env.TECHNIK_ID = 'TECHNIK';

const fs = require('fs');
const path = require('path');
const { Collection, ModalBuilder, ChannelType, AuditLogEvent } = require('discord.js');

const KORZEN = path.join(__dirname, '..');
const wymagaj = (p) => require(path.join(KORZEN, p));

let bledy = 0;
let testy = 0;
function sprawdz(warunek, opis) {
  testy++;
  if (!warunek) {
    bledy++;
    console.error(`  ✗ ${opis}`);
  }
}
function sekcja(nazwa) {
  console.log(`• ${nazwa}`);
}
async function bezpiecznie(opis, fn) {
  try {
    await fn();
  } catch (e) {
    sprawdz(false, `${opis}: ${e.stack || e.message}`);
  }
}

// Logi trafiają do tablicy zamiast na Discorda
const logi = [];
const logiOpisy = [];
const logger = wymagaj('utils/logger.js');
logger.log = async (_c, o) => { logi.push(o.tytul); logiOpisy.push(o.opis); };
const wyslaneWyslij = [];
logger.wyslij = async (_c, kanal, p) => { wyslaneWyslij.push({ ...p, kanal }); return { id: 'WYSLANA' }; };

const db = wymagaj('database/db.js');
const config = wymagaj('config.js');
const karty = wymagaj('utils/karty.js');

(async () => {
  // ---------------------------------------------------------------------
  sekcja('Ładowanie plików i komend');
  const handlery = {};
  const nazwyKomend = new Set();
  for (const katalog of ['utils', 'modules', 'handlers', 'events', 'commands']) {
    for (const plik of fs.readdirSync(path.join(KORZEN, katalog)).filter(f => f.endsWith('.js'))) {
      await bezpiecznie(`${katalog}/${plik}`, async () => {
        const m = wymagaj(`${katalog}/${plik}`);
        if (katalog === 'commands') {
          sprawdz(m.data && typeof m.execute === 'function', `${plik}: brak data/execute`);
          const json = m.data.toJSON();
          sprawdz(!nazwyKomend.has(json.name), `zdublowana komenda /${json.name}`);
          nazwyKomend.add(json.name);
        }
        if (katalog === 'events') sprawdz(m.name && typeof m.execute === 'function', `${plik}: brak name/execute`);
        if (katalog === 'modules' && typeof m.rejestruj === 'function') {
          m.rejestruj({
            zarejestruj: (prefix, h) => {
              sprawdz(!handlery[prefix], `zdublowany handler ${prefix}`);
              handlery[prefix] = h;
            },
          });
        }
      });
    }
  }
  const znajdz = (id) => {
    const seg = id.split(':');
    for (let i = seg.length; i > 0; i--) if (handlery[seg.slice(0, i).join(':')]) return handlery[seg.slice(0, i).join(':')];
    return null;
  };

  // ---------------------------------------------------------------------
  sekcja('Konfiguracja ticketów (limity Discorda)');
  const kategorie = config.tickety.kategorie;
  sprawdz(kategorie.length >= 1 && kategorie.length <= 25, 'liczba kategorii 1–25');
  sprawdz(new Set(kategorie.map(k => k.value)).size === kategorie.length, 'unikalne value kategorii');
  for (const k of kategorie) {
    sprawdz(k.label.length <= 80, `${k.value}: etykieta przycisku > 80 znaków`);
    sprawdz(k.pola.length >= 1 && k.pola.length <= 5, `${k.value}: formularz musi mieć 1–5 pól`);
    sprawdz(new Set(k.pola.map(p => p.id)).size === k.pola.length, `${k.value}: zdublowane id pól`);
    for (const p of k.pola) {
      sprawdz(p.label.length <= 45, `${k.value}.${p.id}: etykieta pola > 45 znaków ("${p.label}")`);
      sprawdz(!p.max || p.max <= 4000, `${k.value}.${p.id}: max > 4000`);
      sprawdz(!p.min || !p.max || p.min <= p.max, `${k.value}.${p.id}: min > max`);
    }
    if (k.listGonczy) sprawdz(k.pola.some(p => p.id === k.listGonczy.nick), `${k.value}: listGonczy.nick wskazuje nieistniejące pole`);
  }

  // ---------------------------------------------------------------------
  sekcja('Etykiety pól formularzy w kodzie (max 45 znaków)');
  for (const katalog of ['modules', 'commands']) {
    for (const plik of fs.readdirSync(path.join(KORZEN, katalog)).filter(f => f.endsWith('.js'))) {
      const zrodlo = fs.readFileSync(path.join(KORZEN, katalog, plik), 'utf8');
      for (const m of zrodlo.matchAll(/new TextInputBuilder\(\)[\s\S]{0,200}?\.setLabel\('([^']*)'\)/g)) {
        sprawdz([...m[1]].length <= 45, `${katalog}/${plik}: etykieta pola "${m[1]}" ma ${[...m[1]].length} znaków`);
      }
    }
  }

  // ---------------------------------------------------------------------
  sekcja('Rejestracja komend przy starcie');
  {
    const { zaladujKomendy, zarejestrujKomendy } = wymagaj('handlers/commandHandler.js');
    const wyslane = [];
    const klient = { application: { commands: { set: async (lista, guild) => { wyslane.push({ lista, guild }); return { size: lista.length }; } } } };
    const cicho = console.log;
    console.log = () => {};
    zaladujKomendy(klient);
    await bezpiecznie('rejestracja komend', () => zarejestrujKomendy(klient, 'GILDIA'));
    const bezGildii = await zarejestrujKomendy(klient, '').catch(() => 'blad');
    console.log = cicho;
    sprawdz(wyslane.length === 1 && wyslane[0].guild === 'GILDIA', 'komendy wysłane do Discorda dla serwera z GUILD_ID');
    const wyslanaLista = wyslane[0]?.lista || [];
    sprawdz(wyslanaLista.length === nazwyKomend.size, 'wysłano wszystkie komendy z katalogu commands');
    const recru = wyslanaLista.find(k => k.name === 'recru');
    sprawdz(recru?.options?.some(o => o.name === 'panel'), '/recru panel trafia do Discorda przy starcie');
    sprawdz(bezGildii === null, 'bez GUILD_ID rejestracja jest pomijana bez błędu');
    const ready = fs.readFileSync(path.join(KORZEN, 'events', 'ready.js'), 'utf8');
    sprawdz(ready.includes('zarejestrujKomendy'), 'ready.js rejestruje komendy przy starcie');
  }

  // ---------------------------------------------------------------------
  sekcja('Ankiety');
  {
    const ankiety = wymagaj('modules/ankiety.js');
    // Przyciski to sam tekst odpowiedzi - emoji typu 🅲 Discord odrzucał i cała ankieta się nie wysyłała
    const bazaAnkiet = wymagaj('database/db.js');
    const opcjeAnkiety = ['Tak', 'Nie', 'Nie wiem', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
    const idAnkiety = bazaAnkiet.prepare('INSERT INTO ankiety (pytanie, opcje, wiele, kanal_id, autor_id, utworzono, konczy) VALUES (?, ?, 0, ?, ?, ?, ?)')
      .run('Test?', JSON.stringify(opcjeAnkiety), 'K', 'U', Date.now(), Date.now() + 60000).lastInsertRowid;
    const kartaAnk = ankiety.kartaAnkiety(bazaAnkiet.prepare('SELECT * FROM ankiety WHERE id = ?').get(idAnkiety)).components[0].toJSON();
    const przyciskiAnk = kartaAnk.components.filter(c => c.type === 1).flatMap(r => r.components);
    sprawdz(przyciskiAnk.length === 10, `ankiety: przycisk dla każdej z 10 opcji (jest ${przyciskiAnk.length})`);
    sprawdz(przyciskiAnk.every(b => !b.emoji), 'ankiety: przyciski bez emoji (Discord odrzucał nieprawidłowe emoji)');
    sprawdz(przyciskiAnk.map(b => b.label).join('|') === opcjeAnkiety.join('|'), 'ankiety: przyciski mają tekst odpowiedzi');
    const zrodlo = fs.readFileSync(path.join(KORZEN, 'commands', 'ankieta.js'), 'utf8');
    sprawdz(zrodlo.includes('allowMultiselect') && !/allow_multiselect\s*:/.test(zrodlo),
      'ankieta natywna: wielokrotny wybór przez allowMultiselect (discord.js ignoruje allow_multiselect)');
  }

  // ---------------------------------------------------------------------
  sekcja('Karty (Components V2)');
  const kartyDoSprawdzenia = {
    panelTicketow: () => karty.panelTicketow(kategorie),
    panelWeryfikacji: () => karty.panelWeryfikacji(),
    kartaTicketu: () => karty.kartaTicketu({ ticketId: 1, uzytkownik: '1', kategoria: 'X', przydzielony: '2', pola: [{ label: 'A', wartosc: 'b' }], informacje: ['x'], listGonczy: { id: null } }),
    kartaWynikuTicketu: () => karty.kartaWynikuTicketu(1, config.tickety.wyniki),
    kartaHistoriiTicketu: () => karty.kartaHistoriiTicketu({ ticket: { id: 1, user_id: '1', otwarty: 0, zamkniety: 3600000, wynik: 'udane', ocena: 4, wyjasnienie: 'ok' }, kategoria: 'X', pola: [], wynik: config.tickety.wyniki.udane }),
    kartaListuGonczego: () => karty.kartaListuGonczego({ list: { id: 1, nick: 'Steve', powod: 'x', status: 'aktywny', wystawca_id: '1', wygasa: null }, glowaUrl: 'https://mc-heads.net/avatar/Steve/128', nagrody: [{ nagroda: '5 dia', user_id: '2' }] }),
    kartaListyListow: () => karty.kartaListyListow({ status: 'aktywne', listy: [{ id: 1, nick: 'S', powod: 'x', status: 'aktywny', dolozone: 1 }], total: 1, strona: 1, stron: 2, guildId: 'G', czyStaff: true }),
    kartaModCall: () => karty.kartaModCall({ user_id: '1', kanal_id: '2', waiting: false, status: 'Anulowane' }),
    kartaOstrzezen: () => karty.kartaOstrzezen({ user_id: '1', warny: [{ id: 1, data: 0, wystawca_id: '2', powod: 'x', nieaktywne: 'wygasło' }], avatar: 'https://cdn.discordapp.com/embed/avatars/0.png', waznoscDni: 30, progi: { mute: 3, ban: 5 } }),
    kartaPowitania: () => karty.kartaPowitania({ userId: '1', liczbaCzlonkow: 10, kanalWeryfikacji: '2' }),
    kartaDowodowZatrzymania: () => karty.kartaDowodowZatrzymania({ pliki: [{ nazwa: 'a.png', typ: 'image/png' }, { nazwa: 'b.txt', typ: 'text/plain' }], linki: ['https://x'] }),
    kartaZgloszeniaListu: () => karty.kartaZgloszeniaListu({ list: { id: 1, nick: 'S', powod: 'x' }, zgloszenie: { id: 1, zglaszajacy_id: '2', dowod: 'opis', link: 'https://x', utworzone: 0, status: 'oczekuje', kanal_id: 'K' } }),
  };
  for (const [nazwa, fn] of Object.entries(kartyDoSprawdzenia)) {
    await bezpiecznie(`karta ${nazwa}`, async () => { for (const c of fn().components) c.toJSON(); });
  }

  // ---------------------------------------------------------------------
  sekcja('Formularze (modale) otwierane przez przyciski');
  db.prepare("INSERT INTO panstwa (id, nazwa, lider_id, utworzone) VALUES (1, 'Polska', 'KROL', 0)").run();
  db.prepare("INSERT INTO listy_goncze (id, nick, powod, wystawca_id, status, utworzony) VALUES (1, 'Zly', 'Kradzież', 'GRACZ', 'aktywny', 0)").run();
  db.prepare("INSERT INTO sprawy (id, numer, pozywajacy_id, pozwany_typ, pozwany_wartosc, zarzut, opis, utworzona, sedzia_id, status) VALUES (1, 'SNZ-2026-0001', 'A', 'nick', 'Steve', 'z', 'o', 0, 'STAFFER', 'w_toku')").run();

  const kanaly = new Map();
  const nowyKanal = (id, name = id) => {
    const k = {
      id, name, parentId: null, wyslane: [], members: new Collection(),
      messages: { fetch: async (x) => (typeof x === 'string' ? { edit: async () => {} } : new Collection()), delete: async () => {} },
      permissionOverwrites: { edit: async () => {}, delete: async () => {} },
      send: async (p) => { if (p.components) p.components.forEach(c => (typeof c.toJSON === 'function' ? c.toJSON() : c)); k.wyslane.push(p); return { id: `M${k.wyslane.length}`, url: 'https://discord.com/x', delete: async () => {} }; },
      bulkDelete: async () => {},
      delete: async () => { kanaly.delete(id); },
    };
    kanaly.set(id, k);
    return k;
  };
  for (const id of ['LOGI', 'HIST', 'LG', 'POW']) nowyKanal(id);
  const client = {
    user: { id: 'BOT', tag: 'Bot#0' },
    channels: { fetch: async (id) => kanaly.get(id) || null },
    users: { fetch: async () => ({ send: async () => {} }) },
    fetchWebhook: async () => null,
  };
  let licznikKanalow = 0;
  const guild = {
    id: 'G', ownerId: 'WLASCICIEL', memberCount: 10, client,
    channels: {
      cache: kanaly,
      create: async (o) => Object.assign(nowyKanal(`K${++licznikKanalow}`, o.name), { parentId: o.parent ?? null }),
      fetch: async (id) => kanaly.get(id) || null,
    },
    roles: { cache: new Collection() },
    members: { fetch: async () => null, me: null },
  };
  // Kategoria „Rozprawy sądowe” (domyślne ID z configu)
  kanaly.set('1556035429440954468', { id: '1556035429440954468', type: ChannelType.GuildCategory, name: 'Rozprawy sądowe' });
  const staff = { roles: { cache: new Map([['STAFF', 1]]) }, permissions: { has: () => true } };
  const gracz = { roles: { cache: new Map() }, permissions: { has: () => false } };
  const modale = [];
  const odpowiedzi = [];
  const kolejnoscOdpowiedzi = [];
  const atrapa = (customId, member, extra = {}) => ({
    customId, member, client, guild,
    user: { id: member === staff ? 'STAFFER' : 'GRACZ', username: 'gracz', tag: 'gracz#0' },
    channel: kanaly.get('K1') || nowyKanal('PANEL'),
    values: [],
    isStringSelectMenu: () => false,
    isFromMessage: () => true,
    isMessageComponent: () => true,
    showModal: async (m) => { modale.push(m.toJSON().custom_id); },
    reply: async (p) => { if (p.components) p.components.forEach(c => c.toJSON()); odpowiedzi.push(p); },
    followUp: async () => {},
    update: async (p) => { if (p.components) p.components.forEach(c => c.toJSON()); odpowiedzi.push(p); },
    deferReply: async () => { kolejnoscOdpowiedzi.push('defer'); },
    deferUpdate: async () => { kolejnoscOdpowiedzi.push('defer'); },
    editReply: async (p) => { if (p.components) p.components.forEach(c => c.toJSON()); odpowiedzi.push(p); kolejnoscOdpowiedzi.push('edit'); },
    ...extra,
  });
  const otwieraModal = async (customId, member = staff, extra = {}) => {
    const przed = modale.length;
    await bezpiecznie(`modal z ${customId}`, () => znajdz(customId)(atrapa(customId, member, extra)));
    sprawdz(modale.length === przed + 1, `${customId} nie otworzył formularza`);
  };
  for (const k of kategorie) await otwieraModal(`ticket:kategoria:${k.value}`, gracz);
  await otwieraModal('list:zglos:1');
  await otwieraModal('list:nagroda:1');
  await otwieraModal('list:edytuj:1');
  // Nowy flow wyroku: najpierw panel wyboru "kogo dotyczy", modal po kliknięciu typu
  await otwieraModal('sad:wyrok-wobec:1:pozwany');
  await otwieraModal('sad:dowod:1');
  await otwieraModal('panstwo:dodaj:1', gracz, { user: { id: 'KROL', username: 'krol' } });
  await otwieraModal('weryfikacja:start', gracz);

  // ---------------------------------------------------------------------
  sekcja('Ticket: otwarcie → przejęcie → zamknięcie');
  const kat = kategorie[0];
  const dane = Object.fromEntries(kat.pola.map(p => [p.id, p.nick ? 'Steve' : 'x'.repeat(Math.max(p.min || 1, 12))]));
  await bezpiecznie('formularz ticketu', () => znajdz(`ticket:formularz:${kat.value}`)(atrapa(`ticket:formularz:${kat.value}`, gracz, {
    fields: { getTextInputValue: (id) => dane[id] || '' },
  })));
  const ticket = db.prepare('SELECT * FROM tickety WHERE id = 1').get();
  sprawdz(ticket && ticket.status === 'otwarty', 'ticket utworzony');
  sprawdz(ticket && ticket.narada_id, 'kanał narady utworzony');
  await bezpiecznie('przejęcie', () => znajdz('ticket:przejmij')(atrapa('ticket:przejmij', staff)));
  sprawdz(db.prepare('SELECT przydzielony FROM tickety WHERE id = 1').get().przydzielony === 'STAFFER', 'ticket przejęty');
  await otwieraModal('ticket:wynik:1:udane');
  await bezpiecznie('zamknięcie', () => znajdz('ticket:zamknij-modal')(atrapa('ticket:zamknij-modal:1:udane', staff, {
    fields: { getTextInputValue: () => 'Sprawa rozwiązana pomyślnie' },
  })));
  sprawdz(db.prepare('SELECT status, wynik FROM tickety WHERE id = 1').get().wynik === 'udane', 'ticket zamknięty z wynikiem');
  sprawdz(kanaly.get('HIST').wyslane.length >= 1, 'wpis w historii ticketów');

  // Skargi i wnioski: ticket widzi i może przejąć ranga sądu (bez roli staffu)
  await bezpiecznie('skargi i wnioski', async () => {
    const katSkargi = kategorie.find(k => k.value === 'skargi');
    sprawdz(katSkargi?.label === 'Skargi i wnioski', 'kategoria ticketów „Skargi i wnioski”');
    const adminSaduPrzed = config.role.adminSadu;
    config.role.adminSadu = ['SAD'];
    const tworzenie = guild.channels.create;
    const opcjeKanalow = [];
    guild.channels.create = async (o) => { opcjeKanalow.push(o); return tworzenie(o); };
    const daneSkargi = Object.fromEntries(katSkargi.pola.map(p => [p.id, p.nick ? 'Steve' : 'x'.repeat(Math.max(p.min || 1, 25))]));
    await znajdz('ticket:formularz:skargi')(atrapa('ticket:formularz:skargi', gracz, { fields: { getTextInputValue: (id) => daneSkargi[id] || '' } }));
    guild.channels.create = tworzenie;
    const skarga = db.prepare("SELECT * FROM tickety WHERE kategoria_kod = 'skargi'").get();
    sprawdz(skarga && opcjeKanalow[0]?.permissionOverwrites.some(o => o.id === 'SAD'), 'ranga sądu widzi ticket skargi');
    const sedziaSadu = { roles: { cache: new Map([['SAD', 1]]) }, permissions: { has: () => false } };
    await znajdz('ticket:przejmij')(atrapa('ticket:przejmij', sedziaSadu, { user: { id: 'SEDZIA_SADU' }, channel: kanaly.get(skarga.kanal_id) }));
    sprawdz(db.prepare('SELECT przydzielony FROM tickety WHERE id = ?').get(skarga.id).przydzielony === 'SEDZIA_SADU', 'ranga sądu może przejąć skargę');
    config.role.adminSadu = adminSaduPrzed;
    db.prepare("UPDATE tickety SET status = 'zamkniety' WHERE id = ?").run(skarga.id);
  });

  // ---------------------------------------------------------------------
  sekcja('Ticket: dwa kanały — dla gracza i narada staffu');
  await bezpiecznie('ticket tworzy kanał gracza i kanał narady', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    // Role istnieją na serwerze (narada pomija ID ról, których nie ma w guild.roles.cache)
    for (const id of ['STAFF', 'SAD']) guild.roles.cache.set(id, { id, position: 1 });
    const adminSaduPrzed = config.role.adminSadu;
    config.role.adminSadu = ['SAD'];
    const tworzenie = guild.channels.create;
    const utworzone = [];
    guild.channels.create = async (o) => { const k = await tworzenie(o); utworzone.push({ opcje: o, kanal: k }); return k; };
    const logiPrzed = logi.length;
    const katSkargi = kategorie.find(k => k.value === 'skargi');
    const dane = Object.fromEntries(katSkargi.pola.map(p => [p.id, p.nick ? 'Steve' : 'x'.repeat(Math.max(p.min || 1, 25))]));
    const graczDwaKanaly = { id: 'GRACZ_2K', roles: { cache: new Map() }, permissions: { has: () => false } };
    try {
      await znajdz('ticket:formularz:skargi')(atrapa('ticket:formularz:skargi', graczDwaKanaly, {
        user: { id: 'GRACZ_2K', username: 'Gracz2K', tag: 'Gracz2K#0' },
        fields: { getTextInputValue: (id) => dane[id] || '' },
      }));
    } finally {
      guild.channels.create = tworzenie;
      config.role.adminSadu = adminSaduPrzed;
    }

    const t = db.prepare("SELECT * FROM tickety WHERE user_id = 'GRACZ_2K'").get();
    sprawdz(t && t.status === 'otwarty', 'dwa kanały: ticket zapisany w bazie');
    sprawdz(utworzone.length === 2, `dwa kanały: utworzono dokładnie 2 kanały (jest ${utworzone.length})`);
    const [ticketK, naradaK] = utworzone;
    if (!t || !ticketK || !naradaK) return;

    const ow = (wpis, id) => wpis.opcje.permissionOverwrites.find(o => o.id === id);
    const widzi = (wpis, id) => !!ow(wpis, id)?.allow?.includes(PermissionFlagsBits.ViewChannel);
    const ukryty = (wpis, id) => !!ow(wpis, id)?.deny?.includes(PermissionFlagsBits.ViewChannel);

    // Kanał gracza
    sprawdz(t.kanal_id === ticketK.kanal.id, 'kanał gracza: zapisany jako kanał ticketu');
    sprawdz(ukryty(ticketK, guild.id), 'kanał gracza: ukryty dla @everyone');
    sprawdz(widzi(ticketK, 'GRACZ_2K'), 'kanał gracza: widzi go autor ticketu');
    sprawdz(widzi(ticketK, 'STAFF'), 'kanał gracza: widzi go staff');
    sprawdz(widzi(ticketK, 'SAD'), 'kanał gracza: widzi go ranga sądu (skargi)');
    sprawdz(ticketK.kanal.wyslane.length >= 2, 'kanał gracza: ping i karta ticketu wysłane');

    // Kanał narady staffu
    sprawdz(t.narada_id === naradaK.kanal.id, 'narada: zapisana przy tickecie (narada_id)');
    sprawdz(t.narada_id !== t.kanal_id, 'narada: to inny kanał niż kanał gracza');
    sprawdz(naradaK.opcje.name === `sprawa-gracz2k-${t.id}-administracja`, `narada: nazwa sprawa-<nick>-<id>-administracja (jest ${naradaK.opcje.name})`);
    sprawdz(ukryty(naradaK, guild.id), 'narada: ukryta dla @everyone');
    sprawdz(!ow(naradaK, 'GRACZ_2K'), 'narada: autor ticketu NIE ma dostępu');
    sprawdz(widzi(naradaK, 'STAFF'), 'narada: widzi ją staff');
    sprawdz(widzi(naradaK, 'SAD'), 'narada: widzi ją ranga sądu (skargi)');
    sprawdz(widzi(naradaK, 'TECHNIK'), 'narada: widzi ją technik');
    sprawdz(widzi(naradaK, 'BOT'), 'narada: bot ma dostęp');
    const kartaNarady = JSON.stringify(naradaK.kanal.wyslane[0] || {});
    sprawdz(kartaNarady.includes('Narada administracji') && kartaNarady.includes(`<#${t.kanal_id}>`), 'narada: karta z formularzem i linkiem do kanału gracza');

    // Log otwarcia wskazuje oba kanały i nie zgłasza problemu
    const noweLogi = logi.slice(logiPrzed).map((t, i) => `${t}\n${logiOpisy[logiPrzed + i]}`).join('\n');
    sprawdz(noweLogi.includes(`<#${t.narada_id}>`), 'log otwarcia: zawiera link do narady');
    sprawdz(!noweLogi.includes('Nie utworzono narady') && !noweLogi.includes('utworzona z problemami'), 'log otwarcia: bez błędów narady');
    db.prepare("UPDATE tickety SET status = 'zamkniety' WHERE id = ?").run(t.id);
  });

  await bezpiecznie('ta sama rola w ROLA_STAFF i ROLA_HELPER', async () => {
    // Discord odrzuca wiadomość z powtórzoną rolą w allowed_mentions (SET_TYPE_ALREADY_CONTAINS_VALUE)
    const helperPrzed = config.role.helper;
    config.role.helper = ['STAFF', 'HELPER_X'];
    const tworzenie = guild.channels.create;
    const utworzone = [];
    guild.channels.create = async (o) => {
      const k = await tworzenie(o);
      const wyslij = k.send;
      k.send = async (p) => {
        const role = p.allowedMentions?.roles || [];
        if (new Set(role).size !== role.length) throw new Error('allowed_mentions.roles[SET_TYPE_ALREADY_CONTAINS_VALUE]');
        return wyslij(p);
      };
      utworzone.push({ opcje: o, kanal: k });
      return k;
    };
    const kat = kategorie[0];
    const dane = Object.fromEntries(kat.pola.map(p => [p.id, p.nick ? 'Steve' : 'x'.repeat(Math.max(p.min || 1, 12))]));
    const g = { id: 'GRACZ_DUP', roles: { cache: new Map() }, permissions: { has: () => false } };
    try {
      await znajdz(`ticket:formularz:${kat.value}`)(atrapa(`ticket:formularz:${kat.value}`, g, {
        user: { id: 'GRACZ_DUP', username: 'graczdup', tag: 'graczdup#0' },
        fields: { getTextInputValue: (id) => dane[id] || '' },
      }));
    } finally {
      guild.channels.create = tworzenie;
      config.role.helper = helperPrzed;
    }
    const t = db.prepare("SELECT * FROM tickety WHERE user_id = 'GRACZ_DUP'").get();
    const kanalT = utworzone[0]?.kanal;
    const ping = kanalT?.wyslane[0];
    sprawdz(ping && new Set(ping.allowedMentions.roles).size === ping.allowedMentions.roles.length, 'duplikat roli: ping bez powtórzonych ról');
    sprawdz(ping && (ping.content.match(/<@&STAFF>/g) || []).length === 1, 'duplikat roli: rola pingowana raz');
    const idOw = utworzone[0]?.opcje.permissionOverwrites.map(o => o.id) || [];
    sprawdz(new Set(idOw).size === idOw.length, 'duplikat roli: kanał bez powtórzonych uprawnień');
    sprawdz(t?.narada_id && kanalT?.wyslane.length >= 2, 'duplikat roli: ticket powstał w całości (karta + narada)');
    if (t) db.prepare("UPDATE tickety SET status = 'zamkniety' WHERE id = ?").run(t.id);
  });

  await bezpiecznie('nieudany ping nie przerywa zakładania ticketu', async () => {
    const tworzenie = guild.channels.create;
    let pierwszy = true;
    guild.channels.create = async (o) => {
      const k = await tworzenie(o);
      if (pierwszy) {
        pierwszy = false;
        const wyslij = k.send;
        k.send = async (p) => { if (p.content) throw new Error('Invalid Form Body'); return wyslij(p); };
      }
      return k;
    };
    const kat = kategorie[0];
    const dane = Object.fromEntries(kat.pola.map(p => [p.id, p.nick ? 'Steve' : 'x'.repeat(Math.max(p.min || 1, 12))]));
    const g = { id: 'GRACZ_PING', roles: { cache: new Map() }, permissions: { has: () => false } };
    try {
      await znajdz(`ticket:formularz:${kat.value}`)(atrapa(`ticket:formularz:${kat.value}`, g, {
        user: { id: 'GRACZ_PING', username: 'graczping', tag: 'graczping#0' },
        fields: { getTextInputValue: (id) => dane[id] || '' },
      }));
    } finally {
      guild.channels.create = tworzenie;
    }
    const t = db.prepare("SELECT * FROM tickety WHERE user_id = 'GRACZ_PING'").get();
    sprawdz(t?.wiadomosc_id && t?.narada_id, 'błąd pingu: karta ticketu i narada i tak powstały');
    if (t) db.prepare("UPDATE tickety SET status = 'zamkniety' WHERE id = ?").run(t.id);
  });

  // config.js: to samo ID dwa razy w jednej zmiennej ROLA_* liczy się raz
  await bezpiecznie('lista ról bez powtórzeń', async () => {
    const przed = process.env.ROLA_HELPER;
    process.env.ROLA_HELPER = '111, 222,111';
    delete require.cache[require.resolve(path.join(KORZEN, 'config.js'))];
    const swiezy = require(path.join(KORZEN, 'config.js'));
    sprawdz(JSON.stringify(swiezy.role.helper) === '["111","222"]', 'config: powtórzone ID roli usunięte');
    if (przed === undefined) delete process.env.ROLA_HELPER; else process.env.ROLA_HELPER = przed;
    delete require.cache[require.resolve(path.join(KORZEN, 'config.js'))];
    require.cache[require.resolve(path.join(KORZEN, 'config.js'))] = { id: 'x', filename: 'x', loaded: true, exports: config };
  });

  await bezpiecznie('narada powstaje mimo błędu kategorii', async () => {
    // Discord odrzuca kanał w kategorii (np. 50 kanałów) - narada ma powstać bez kategorii, a log podać powód
    const kategoriaPrzed = config.kanaly.kategoriaNarady;
    kanaly.set('KAT_NARADY', { id: 'KAT_NARADY', type: ChannelType.GuildCategory, name: 'Narady', children: { cache: new Collection() } });
    config.kanaly.kategoriaNarady = 'KAT_NARADY';
    const tworzenie = guild.channels.create;
    guild.channels.create = async (o) => {
      if (o.parent === 'KAT_NARADY') throw new Error('Maximum number of channels in category reached (50)');
      return tworzenie(o);
    };
    const logiPrzed = logi.length;
    const kat = kategorie[0];
    const dane = Object.fromEntries(kat.pola.map(p => [p.id, p.nick ? 'Steve' : 'x'.repeat(Math.max(p.min || 1, 12))]));
    const g = { id: 'GRACZ_KAT', roles: { cache: new Map() }, permissions: { has: () => false } };
    try {
      await znajdz(`ticket:formularz:${kat.value}`)(atrapa(`ticket:formularz:${kat.value}`, g, {
        user: { id: 'GRACZ_KAT', username: 'graczkat', tag: 'graczkat#0' },
        fields: { getTextInputValue: (id) => dane[id] || '' },
      }));
    } finally {
      guild.channels.create = tworzenie;
      config.kanaly.kategoriaNarady = kategoriaPrzed;
      kanaly.delete('KAT_NARADY');
    }
    const t = db.prepare("SELECT * FROM tickety WHERE user_id = 'GRACZ_KAT'").get();
    const narada = t?.narada_id && kanaly.get(t.narada_id);
    sprawdz(narada, 'błąd kategorii: narada i tak utworzona');
    sprawdz(narada && narada.parentId === null, 'błąd kategorii: narada bez kategorii');
    const noweLogi = logi.slice(logiPrzed).map((t, i) => `${t}\n${logiOpisy[logiPrzed + i]}`).join('\n');
    sprawdz(noweLogi.includes('Maximum number of channels'), 'błąd kategorii: przyczyna trafia do logów');
    if (t) db.prepare("UPDATE tickety SET status = 'zamkniety' WHERE id = ?").run(t.id);
  });

  // ---------------------------------------------------------------------
  sekcja('Ostrzeżenia: wygasanie i wyroki sądu');
  const ostrz = wymagaj('modules/ostrzezenia.js');
  const stare = Date.now() - (config.ostrzezenia.waznoscDni + 1) * 86400000;
  db.prepare('INSERT INTO ostrzezenia (user_id, powod, wystawca_id, data, sprawa_id) VALUES (?, ?, ?, ?, ?)').run('W', 'stary', 'S', stare, null);
  db.prepare('INSERT INTO ostrzezenia (user_id, powod, wystawca_id, data, sprawa_id) VALUES (?, ?, ?, ?, ?)').run('W', 'wyrok', 'S', Date.now(), 1);
  db.prepare('INSERT INTO ostrzezenia (user_id, powod, wystawca_id, data, sprawa_id) VALUES (?, ?, ?, ?, ?)').run('W', 'nowy', 'S', Date.now(), null);
  sprawdz(ostrz.liczAktywne('W') === (config.ostrzezenia.liczWyrokiSadu ? 2 : 1), 'liczą się tylko aktywne ostrzeżenia');

  // ---------------------------------------------------------------------
  sekcja('Automod');
  const automod = wymagaj('modules/automod.js');
  const usuniete = [];
  const wiadomosc = (tresc, id) => ({
    id, content: tresc, guild, client, system: false, webhookId: null,
    author: { id: 'SPAMER', tag: 's#0', bot: false },
    member: { roles: { cache: new Map() }, permissions: { has: () => false }, moderatable: false, isCommunicationDisabled: () => false },
    channelId: 'CH', channel: { id: 'CH', parentId: null, send: async () => null, bulkDelete: async (ids) => usuniete.push(...ids), messages: { delete: async (x) => usuniete.push(x) } },
    mentions: { users: new Collection(), roles: new Collection() },
  });
  await automod.obsluzWiadomosc(wiadomosc('wbijajcie discord.gg/abc123', 'A1'));
  sprawdz(usuniete.includes('A1'), 'zaproszenie usunięte');
  await automod.obsluzWiadomosc(wiadomosc('@everyone patrzcie', 'A2'));
  sprawdz(usuniete.includes('A2'), '@everyone usunięte');
  for (let i = 0; i < config.automod.flood.wiadomosci; i++) await automod.obsluzWiadomosc(wiadomosc(`spam ${i}`, `F${i}`));
  sprawdz(usuniete.includes('F0'), 'flood wykryty');
  const zwykla = wiadomosc('cześć', 'OK');
  zwykla.author = { id: 'NORMALNY', tag: 'n#0', bot: false };
  await automod.obsluzWiadomosc(zwykla);
  sprawdz(!usuniete.includes('OK'), 'zwykła wiadomość nie jest usuwana');

  // ---------------------------------------------------------------------
  sekcja('Antynuke');
  const antynuke = wymagaj('modules/antynuke.js');
  const zdarzenia = [];
  const czlonek = (id) => ({
    id, user: { bot: false }, manageable: true, bannable: true, kickable: true,
    roles: { cache: new Collection(), set: async () => zdarzenia.push(`role:${id}`), remove: async () => zdarzenia.push(`zdjeto:${id}`) },
    ban: async () => {}, kick: async () => {},
  });
  guild.members.fetch = async (id) => czlonek(id);
  guild.members.unban = async (id) => zdarzenia.push(`unban:${id}`);
  guild.members.ban = async () => {};
  for (let i = 0; i < config.antynuke.progi.ban; i++) {
    await antynuke.obsluzWpisAudytu({ action: AuditLogEvent.MemberBanAdd, executorId: 'NUKER', targetId: `V${i}`, changes: [] }, guild);
  }
  sprawdz(zdarzenia.includes('role:NUKER') && zdarzenia.includes('unban:V0'), 'masowe bany: kara i odbanowanie');
  const rolaAdmin = { id: 'ADMINROLA', permissions: { bitfield: 8n } };
  guild.roles.cache.set('ADMINROLA', rolaAdmin);
  await antynuke.obsluzWpisAudytu({ action: AuditLogEvent.MemberRoleUpdate, executorId: 'OBCY', targetId: 'KUMPEL', changes: [{ key: '$add', new: [{ id: 'ADMINROLA' }] }] }, guild);
  sprawdz(zdarzenia.includes('zdjeto:KUMPEL'), 'nadanie roli admina cofnięte');
  zdarzenia.length = 0;
  await antynuke.obsluzWpisAudytu({ action: AuditLogEvent.MemberBanAdd, executorId: 'WLASCICIEL', targetId: 'X', changes: [] }, guild);
  sprawdz(zdarzenia.length === 0, 'właściciel serwera jest na whiteliście');

  // ---------------------------------------------------------------------
  sekcja('Blokada botów: nowy bot bez uprawnień, zmienia je tylko właściciel');
  const blokada = wymagaj('modules/blokada-botow.js');
  const zapisBota = () => db.prepare("SELECT * FROM boty_uprawnienia WHERE bot_id = 'NOWYBOT'").get();
  const zmianyRoliBota = [];
  const rolaBota = {
    id: 'ROLA_NOWY', guild, managed: true, tags: { botId: 'NOWYBOT' }, permissions: { bitfield: 8n },
    setPermissions: async (b) => { rolaBota.permissions = { bitfield: BigInt(b) }; zmianyRoliBota.push(BigInt(b)); return rolaBota; },
  };
  guild.roles.cache.set('ROLA_NOWY', rolaBota);
  guild.roles.botRoleFor = (u) => [...guild.roles.cache.values()].find(r => r.tags?.botId === (u.id || u)) || null;
  guild.roles.fetch = async (id) => (id ? guild.roles.cache.get(id) : guild.roles.cache);
  await blokada.obsluzWpisAudytu({ action: AuditLogEvent.BotAdd, executorId: 'ADMIN_X', targetId: 'NOWYBOT', changes: [] }, guild);
  await wymagaj('events/roleCreate.js').execute(rolaBota);
  sprawdz(rolaBota.permissions.bitfield === 0n, 'nowy bot traci wszystkie uprawnienia');
  sprawdz(zapisBota()?.pierwotne === '8' && zapisBota()?.dodal === 'ADMIN_X', 'zapamiętano, o co prosił bot i kto go dodał');
  await wymagaj('events/guildMemberAdd.js').execute({
    id: 'NOWYBOT', guild, client, user: { id: 'NOWYBOT', bot: true },
    roles: { cache: new Collection([['ROLA_NOWY', rolaBota]]), remove: async () => {} },
  });
  sprawdz(zmianyRoliBota.length === 1, 'rola bota blokowana tylko raz (roleCreate + guildMemberAdd)');

  antynuke.dodajDoWhitelisty('ZAUFANY', 'WLASCICIEL');
  const zmianaUprawnien = (kto, stare, nowe) => blokada.obsluzWpisAudytu({
    action: AuditLogEvent.RoleUpdate, executorId: kto, targetId: 'ROLA_NOWY', changes: [{ key: 'permissions', old: stare, new: nowe }],
  }, guild);
  rolaBota.permissions = { bitfield: 8n };
  await zmianaUprawnien('ZAUFANY', '0', '8');
  sprawdz(rolaBota.permissions.bitfield === 0n, 'admin (nawet z whitelisty antynuke) nie da botowi uprawnień');
  rolaBota.permissions = { bitfield: 2048n };
  await zmianaUprawnien('WLASCICIEL', '0', '2048');
  sprawdz(rolaBota.permissions.bitfield === 2048n && zapisBota().dozwolone === '2048', 'właściciel może zmienić uprawnienia bota');
  rolaBota.permissions = { bitfield: 8n };
  await zmianaUprawnien('ZAUFANY', '2048', '8');
  sprawdz(rolaBota.permissions.bitfield === 2048n, 'cudza zmiana cofnięta do uprawnień ustawionych przez właściciela');

  zdarzenia.length = 0;
  const nadanieRoli = (kto) => blokada.obsluzWpisAudytu({
    action: AuditLogEvent.MemberRoleUpdate, executorId: kto, targetId: 'NOWYBOT', changes: [{ key: '$add', new: [{ id: 'MODROLA' }] }],
  }, guild);
  await nadanieRoli('ZAUFANY');
  sprawdz(zdarzenia.includes('zdjeto:NOWYBOT'), 'rola nadana botowi przez nie-właściciela zdjęta');
  zdarzenia.length = 0;
  await nadanieRoli('WLASCICIEL');
  sprawdz(!zdarzenia.includes('zdjeto:NOWYBOT'), 'właściciel może nadać botowi rolę');

  const kanalNadp = nowyKanal('KANAL_NADP');
  const nadpisania = [];
  kanalNadp.permissionOverwrites = {
    cache: new Collection(),
    delete: async (id) => nadpisania.push(`usun:${id}`),
    create: async (id, o, opcje) => nadpisania.push(`ustaw:${id}:${opcje.type}:${JSON.stringify(o)}`),
  };
  await blokada.obsluzWpisAudytu({
    action: AuditLogEvent.ChannelOverwriteCreate, executorId: 'ZAUFANY', targetId: 'KANAL_NADP',
    extra: { id: 'NOWYBOT', type: 1 }, changes: [{ key: 'allow', new: '8' }],
  }, guild);
  sprawdz(nadpisania.includes('usun:NOWYBOT'), 'nowe uprawnienia bota na kanale usunięte');
  await blokada.obsluzWpisAudytu({
    action: AuditLogEvent.ChannelOverwriteUpdate, executorId: 'ZAUFANY', targetId: 'KANAL_NADP',
    extra: { id: 'ROLA_NOWY', type: 0 }, changes: [{ key: 'allow', old: '0', new: '1024' }, { key: 'deny', old: '1024', new: '0' }],
  }, guild);
  sprawdz(nadpisania.some(n => n.startsWith('ustaw:ROLA_NOWY:0:') && n.includes('"ViewChannel":false')), 'zmiana uprawnień roli bota na kanale cofnięta');
  const przedWlascicielem = nadpisania.length;
  await blokada.obsluzWpisAudytu({
    action: AuditLogEvent.ChannelOverwriteCreate, executorId: 'WLASCICIEL', targetId: 'KANAL_NADP',
    extra: { id: 'NOWYBOT', type: 1 }, changes: [],
  }, guild);
  sprawdz(nadpisania.length === przedWlascicielem, 'właściciel może dać botowi uprawnienia na kanale');

  const odpBot = [];
  const komendaBot = wymagaj('commands/bot-uprawnienia.js');
  const interakcjaBot = (userId, sub) => ({
    guild, client, user: { id: userId }, member: gracz,
    options: { getSubcommand: () => sub, getUser: () => ({ id: 'NOWYBOT', bot: true }) },
    reply: async (p) => { p.components.forEach(c => c.toJSON()); odpBot.push(JSON.stringify(p.components[0].toJSON())); },
  });
  await komendaBot.execute(interakcjaBot('ZAUFANY', 'przywroc'));
  sprawdz(odpBot[0]?.includes('Brak uprawnień') && rolaBota.permissions.bitfield === 2048n, 'tylko właściciel przywraca uprawnienia komendą');
  await komendaBot.execute(interakcjaBot('WLASCICIEL', 'przywroc'));
  sprawdz(rolaBota.permissions.bitfield === 8n && zapisBota().dozwolone === '8', 'właściciel przywraca uprawnienia, o które prosił bot');
  await komendaBot.execute(interakcjaBot('WLASCICIEL', 'lista'));
  sprawdz(odpBot[2]?.includes('NOWYBOT'), 'lista botów objętych blokadą');

  await blokada.zablokujRole({ id: 'ROLA_NASZ', guild, tags: { botId: 'BOT' }, permissions: { bitfield: 8n }, setPermissions: async () => { throw new Error('nie wolno'); } });
  sprawdz(!db.prepare("SELECT 1 FROM boty_uprawnienia WHERE bot_id = 'BOT'").get(), 'SNZ_bot nie blokuje samego siebie');

  // ---------------------------------------------------------------------
  sekcja('Odtwarzanie kanału, backup wiadomości, automod na boty, /clear, /pozew');
  const tworzoneKanaly = [];
  const tworzenieKanalu = guild.channels.create;
  guild.channels.create = async (o) => { await new Promise(r => setTimeout(r, 20)); tworzoneKanaly.push(o.name); return nowyKanal(`ODT${tworzoneKanaly.length}`, o.name); };
  antynuke.zapamietajKanal({ id: 'USUNIETY', name: 'ogloszenia', type: ChannelType.GuildText, guild, parentId: null, position: 1, permissionOverwrites: { cache: new Collection() } });
  await Promise.all([antynuke.odtworzKanaly(guild, ['USUNIETY']), antynuke.odtworzKanaly(guild, ['USUNIETY'])]);
  sprawdz(tworzoneKanaly.length === 1, 'ochrona kanałów i antynuke nie odtworzą kanału dwa razy');
  guild.channels.create = tworzenieKanalu;

  const backup = wymagaj('modules/backup-wiadomosci.js');
  const wiadomoscGracza = (id, tresc, extra = {}) => ({
    id, guild, channelId: 'KANAL_B', channel: { isThread: () => false }, content: tresc, system: false, createdTimestamp: Date.now(),
    author: { id: 'GRACZ', bot: false, username: 'gracz', displayAvatarURL: () => null }, attachments: new Collection(), ...extra,
  });
  backup.zapamietaj(wiadomoscGracza('B1', 'cześć'));
  backup.aktualizuj(wiadomoscGracza('B1', null, { partial: true }));
  const kopiaB = () => db.prepare("SELECT tresc FROM wiadomosci_kopie WHERE wiadomosc_id = 'B1'").get();
  sprawdz(kopiaB()?.tresc === 'cześć', 'niepełna edycja nie czyści kopii wiadomości');
  backup.usunKopieKanalu('KANAL_B');
  sprawdz(!kopiaB(), 'kopie wiadomości usuniętego kanału są sprzątane');

  const ukaraneBoty = [];
  const wiadomoscBota = (autorId, id) => ({
    ...wiadomosc('discord.gg/reklama', id),
    author: { id: autorId, tag: 'b#0', bot: true },
    member: {
      user: { bot: true }, bannable: true, kickable: true, roles: { cache: new Map() }, permissions: { has: () => true },
      ban: async () => ukaraneBoty.push(autorId), kick: async () => ukaraneBoty.push(autorId),
    },
  });
  await automod.obsluzWiadomosc(wiadomoscBota('OBCYBOT', 'AB1'));
  sprawdz(usuniete.includes('AB1') && ukaraneBoty.includes('OBCYBOT'), 'automod banuje spamującego bota');
  antynuke.dodajDoWhitelisty('ZAUFANYBOT', 'WLASCICIEL');
  await automod.obsluzWiadomosc(wiadomoscBota('ZAUFANYBOT', 'AB2'));
  sprawdz(usuniete.includes('AB2') && ukaraneBoty.includes('ZAUFANYBOT'), 'bot nie jest pomijany nawet z whitelisty i uprawnieniami moderatora');

  const odpClear = [];
  await wymagaj('commands/clear.js').execute({
    member: staff, user: { id: 'STAFFER' }, client, channel: { ...kanaly.get('LOGI'), type: ChannelType.GuildText },
    options: { getInteger: () => 10, getUser: () => null },
    deferReply: async () => {}, editReply: async (p) => odpClear.push(JSON.stringify(p.components[0].toJSON())),
  });
  sprawdz(odpClear[0]?.includes('Kanałów z logami nie można czyścić'), '/clear nie czyści kanału logów');

  const przedPozwem = wyslaneWyslij.length;
  await wymagaj('commands/pozew.js').execute({
    guild, client, user: { id: 'POWOD_POZWU' }, member: gracz,
    options: {
      getString: (n) => ({ 'typ-pozwanego': 'gracz', zarzut: 'kradzież', opis: 'ukradł diamenty' }[n] ?? null),
      getUser: () => ({ id: 'POZWANY_POZWU', bot: false }),
    },
    deferReply: async () => {}, editReply: async () => {}, reply: async () => {},
  });
  db.prepare("DELETE FROM sprawy WHERE pozywajacy_id = 'POWOD_POZWU'").run(); // dalsze testy używają własnych ID spraw
  const pingPozwu = wyslaneWyslij.slice(przedPozwem).find(p => p.content?.includes('czeka na sędziego'));
  sprawdz(pingPozwu?.content.startsWith('<@&STAFF>') && JSON.stringify(pingPozwu.allowedMentions) === '{"roles":["STAFF"]}', '/pozew poprawnie pinguje role staffu');

  // ---------------------------------------------------------------------
  sekcja('Sąd: konflikt interesów, brak odwołań, stały sędzia');
  const sad = wymagaj('modules/sad.js');
  db.prepare("INSERT INTO panstwa (id, nazwa, lider_id, utworzone) VALUES (2, 'Niemcy', 'KROL2', 0)").run();
  db.prepare("INSERT INTO weryfikacja (user_id, nick, data) VALUES ('SEDZIA_PL', 'SedziaPL', 0), ('SEDZIA_OK', 'SedziaOK', 0)").run();
  db.prepare("INSERT INTO panstwa_czlonkowie (panstwo_id, nick, dodany) VALUES (1, 'SedziaPL', 0)").run();
  const sprawaGracz = { pozywajacy_id: 'KROL2', pozwany_typ: 'gracz', pozwany_wartosc: 'POZWANY' };
  sprawdz(sad.konfliktInteresow(sprawaGracz, 'POZWANY'), 'pozwany gracz nie może sądzić własnej sprawy');
  sprawdz(sad.konfliktInteresow(sprawaGracz, 'KROL2'), 'pozywający nie może sądzić własnej sprawy');
  const sprawaPanstwo = { pozywajacy_id: 'KROL2', pozwany_typ: 'panstwo', pozwany_wartosc: 'Polska' };
  sprawdz(sad.konfliktInteresow(sprawaPanstwo, 'SEDZIA_PL'), 'członek pozwanego państwa nie może sądzić');
  sprawdz(sad.konfliktInteresow(sprawaPanstwo, 'KROL'), 'król pozwanego państwa nie może sądzić');
  sprawdz(!sad.konfliktInteresow(sprawaPanstwo, 'SEDZIA_OK'), 'neutralny sędzia może sądzić');
  db.prepare("INSERT INTO sprawy (id, numer, pozywajacy_id, pozwany_typ, pozwany_wartosc, zarzut, opis, utworzona, status) VALUES (2, 'SNZ-2026-0002', 'KROL2', 'panstwo', 'Polska', 'z', 'o', 0, 'zlozona')").run();
  await bezpiecznie('przyjęcie z konfliktem', () => znajdz('sad:przyjmij:2')(atrapa('sad:przyjmij:2', staff, { user: { id: 'SEDZIA_PL' } })));
  sprawdz(!db.prepare('SELECT sedzia_id FROM sprawy WHERE id = 2').get().sedzia_id, 'sędzia z konfliktem nie przyjął sprawy');
  kolejnoscOdpowiedzi.length = 0;
  await bezpiecznie('przyjęcie', () => znajdz('sad:przyjmij:2')(atrapa('sad:przyjmij:2', staff, { user: { id: 'SEDZIA_OK' } })));
  sprawdz(db.prepare('SELECT sedzia_id FROM sprawy WHERE id = 2').get().sedzia_id === 'SEDZIA_OK', 'neutralny sędzia przyjął sprawę');
  sprawdz(kolejnoscOdpowiedzi.join(',') === 'defer,edit', '„Przyjmij” potwierdza kliknięcie od razu (bez limitu 3 s Discorda)');
  await bezpiecznie('ponowne przyjęcie', () => znajdz('sad:przyjmij:2')(atrapa('sad:przyjmij:2', staff, { user: { id: 'INNY_SEDZIA' } })));
  sprawdz(db.prepare('SELECT sedzia_id FROM sprawy WHERE id = 2').get().sedzia_id === 'SEDZIA_OK', 'sędzia się nie zmienia');
  sprawdz(!sad.nadacRoleSedziego(staff), 'staff przyjmujący sprawę nie dostaje roli Sędzia');
  sprawdz(sad.nadacRoleSedziego(gracz), 'sędzia spoza staffu dostaje rolę Sędzia');
  sprawdz(!sad.nadacRoleSedziego(null), 'brak członka = brak roli');
  const kartaSprawy = JSON.stringify(karty.kartaSprawy({ sprawa: { ...db.prepare('SELECT * FROM sprawy WHERE id = 2').get(), status: 'wyrok', werdykt: 'w', kara: 'k' } }).components[0].toJSON());
  sprawdz(!kartaSprawy.includes('sad:odwol'), 'po wyroku nie ma przycisku odwołania');

  sekcja('Sąd: kategoria, cooldowny, prokurator, publikacja wyroków');
  const ROLA_PROKURATORA = '1563278279941554179';
  const czlonekSadu = (id, role = []) => ({ id, guild, displayName: `Nick_${id}`, user: { id, username: id }, roles: { cache: new Map(role.map(r => [r, 1])) }, permissions: { has: () => false } });
  const liczPozwy = (id) => db.prepare('SELECT COUNT(*) c FROM sprawy WHERE pozywajacy_id = ?').get(id).c;
  const odpowiedziPozwu = [];
  const zlozPozew = (member) => wymagaj('commands/pozew.js').execute({
    guild, client, user: { id: member.id }, member,
    options: {
      getString: (n) => ({ 'typ-pozwanego': 'gracz', zarzut: 'kradzież', opis: 'ukradł diamenty' }[n] ?? null),
      getUser: () => ({ id: 'OSKARZONY', bot: false }),
    },
    deferReply: async () => {}, editReply: async (p) => odpowiedziPozwu.push(JSON.stringify(p.components[0].toJSON())),
    reply: async (p) => odpowiedziPozwu.push(JSON.stringify(p.components[0].toJSON())),
  });
  const cofnijCzas = (id, ms) => db.prepare('UPDATE sprawy SET utworzona = utworzona - ? WHERE pozywajacy_id = ?').run(ms, id);

  const graczSadu = czlonekSadu('POWOD_A');
  await zlozPozew(graczSadu);
  const sprawaA = db.prepare("SELECT * FROM sprawy WHERE pozywajacy_id = 'POWOD_A'").get();
  sprawdz(sprawaA && kanaly.get(sprawaA.kanal_id)?.parentId === '1556035429440954468', 'kanał rozprawy trafia do kategorii „Rozprawy sądowe”');
  await zlozPozew(graczSadu);
  sprawdz(liczPozwy('POWOD_A') === 1 && odpowiedziPozwu.at(-1).includes('Cooldown'), 'drugi pozew w ciągu 12 h jest blokowany');
  cofnijCzas('POWOD_A', 11 * 60 * 60 * 1000);
  await zlozPozew(graczSadu);
  sprawdz(liczPozwy('POWOD_A') === 1, 'zwykły gracz po 11 h nadal ma cooldown');
  cofnijCzas('POWOD_A', 61 * 60 * 1000);
  await zlozPozew(graczSadu);
  sprawdz(liczPozwy('POWOD_A') === 2, 'po 12 h można złożyć kolejny pozew');

  const prokurator = czlonekSadu('PROKURATOR', [ROLA_PROKURATORA]);
  await zlozPozew(prokurator);
  await zlozPozew(prokurator);
  sprawdz(liczPozwy('PROKURATOR') === 1, 'prokurator ma cooldown (drugi pozew od razu zablokowany)');
  cofnijCzas('PROKURATOR', 11 * 60 * 1000);
  await zlozPozew(prokurator);
  sprawdz(liczPozwy('PROKURATOR') === 2, 'prokurator może złożyć kolejny pozew po 10 min');

  const odpCooldown = [];
  const zdejmij = (member, cel) => wymagaj('commands/sprawa-cooldown.js').execute({
    guild, client, user: { id: member.id }, member,
    options: { getUser: () => ({ id: cel.id }) },
    reply: async (p) => odpCooldown.push(JSON.stringify(p.components[0].toJSON())),
  });
  guild.members.fetch = async (id) => (id === 'POWOD_A' ? graczSadu : null);
  await zdejmij(czlonekSadu('GRACZ_X'), graczSadu);
  sprawdz(odpCooldown.at(-1).includes('Brak uprawnień'), 'zwykły gracz nie zdejmie cooldownu');
  await zdejmij(czlonekSadu('PROK2', [ROLA_PROKURATORA]), graczSadu);
  sprawdz(odpCooldown.at(-1).includes('Brak uprawnień'), 'prokurator nie zdejmie cooldownu');
  await zdejmij(czlonekSadu('WLASCICIEL'), graczSadu);
  sprawdz(odpCooldown.at(-1).includes('Cooldown zdjęty'), 'założyciel zdejmuje cooldown');
  await zdejmij(czlonekSadu('TECHNIK'), graczSadu);
  sprawdz(odpCooldown.at(-1).includes('Cooldown zdjęty'), 'technik zdejmuje cooldown');
  await zlozPozew(graczSadu);
  sprawdz(liczPozwy('POWOD_A') === 3, 'po zdjęciu cooldownu można od razu złożyć pozew');
  await zlozPozew(graczSadu);
  sprawdz(liczPozwy('POWOD_A') === 3, 'cooldown wraca po kolejnym pozwie');

  const odpProk = [];
  const przypisz = (member, extra = {}) => wymagaj('commands/sprawa-prokuratora.js').execute({
    guild, client, user: { id: member.id }, member, channelId: sprawaA.kanal_id,
    options: { getString: () => null },
    deferReply: async () => {},
    reply: async (p) => odpProk.push(JSON.stringify(p.components[0].toJSON())),
    editReply: async (p) => odpProk.push(JSON.stringify(p.components[0].toJSON())),
    ...extra,
  });
  await przypisz(czlonekSadu('GRACZ_Y'));
  sprawdz(odpProk.at(-1).includes('Brak uprawnień') && !db.prepare('SELECT prokurator_id FROM sprawy WHERE id = ?').get(sprawaA.id).prokurator_id, 'bez rangi Prokurator nie można zostać oskarżającym');
  db.prepare("INSERT INTO weryfikacja (user_id, nick, data) VALUES ('PROKURATOR', 'ProkuratorMC', 0)").run();
  await przypisz(prokurator);
  const poPrzypisaniu = db.prepare('SELECT * FROM sprawy WHERE id = ?').get(sprawaA.id);
  sprawdz(poPrzypisaniu.prokurator_id === 'PROKURATOR' && poPrzypisaniu.prokurator_nick === 'ProkuratorMC', 'prokurator przypisany (nick z weryfikacji)');
  const kartaZProkuratorem = JSON.stringify(karty.kartaSprawy({ sprawa: poPrzypisaniu }).components[0].toJSON());
  sprawdz(kartaZProkuratorem.includes('⚖️ **Oskarżający:** Prokurator — ProkuratorMC'), 'karta sprawy ma wpis „Oskarżający: Prokurator — nick”');
  await przypisz(czlonekSadu('PROK2', [ROLA_PROKURATORA]));
  sprawdz(db.prepare('SELECT prokurator_id FROM sprawy WHERE id = ?').get(sprawaA.id).prokurator_id === 'PROKURATOR', 'drugi prokurator nie nadpisze oskarżającego');
  sprawdz(sad.konfliktInteresow(poPrzypisaniu, 'PROKURATOR'), 'prokurator-oskarżający nie może sądzić tej sprawy');
  await przypisz(czlonekSadu('PROK3', [ROLA_PROKURATORA]), { channelId: 'ZWYKLY_KANAL' });
  sprawdz(odpProk.at(-1).includes('Brak sprawy'), '/sprawa-prokuratora poza kanałem sprawy wymaga numeru');

  const publikuj = async (id, decyzja) => {
    const przed = wyslaneWyslij.length;
    await znajdz(`sad:wyrok-publikuj:${id}:${decyzja}`)(atrapa(`sad:wyrok-publikuj:${id}:${decyzja}`, staff, { user: { id: 'SEDZIA_OK' } }));
    return wyslaneWyslij.slice(przed).filter(p => p.kanal && JSON.stringify(p.components || []).includes('Wyrok w sprawie'));
  };
  db.prepare("UPDATE sprawy SET status = 'wyrok', sedzia_id = 'SEDZIA_OK', werdykt = 'winny', kara = 'ban', wyrok_data = 1 WHERE id = ?").run(sprawaA.id);
  const wyslanePubliczne = await publikuj(sprawaA.id, 'tak');
  sprawdz(wyslanePubliczne.length === 2 && wyslanePubliczne[0].kanal === '1561390273504878632', 'rozprawa publiczna → kanał „wyroki sądowe”');
  sprawdz(wyslanePubliczne[1]?.kanal === config.kanaly.logiSad, 'publiczny wyrok zapisany w całości w logach sądu');
  sprawdz((await publikuj(sprawaA.id, 'nie')).length === 0, 'decyzja o publikacji zapada raz (brak drugiej wysyłki)');
  const sprawaB = db.prepare("SELECT * FROM sprawy WHERE pozywajacy_id = 'PROKURATOR'").get();
  db.prepare("UPDATE sprawy SET status = 'wyrok', sedzia_id = 'SEDZIA_OK', werdykt = 'w', kara = 'k', wyrok_data = 1 WHERE id = ?").run(sprawaB.id);
  const wyslanePrywatne = await publikuj(sprawaB.id, 'nie');
  sprawdz(wyslanePrywatne.length === 2 && wyslanePrywatne[0].kanal === '1561416148019585165', 'rozprawa niepubliczna → kanał „sprawy-sąd”');
  sprawdz(wyslanePrywatne[1]?.kanal === config.kanaly.logiSad, 'niepubliczny wyrok też zapisany w logach sądu');
  sprawdz(db.prepare('SELECT wyrok_wiadomosc_id, wyrok_log_id FROM sprawy WHERE id = ?').get(sprawaB.id).wyrok_log_id, 'zapamiętano wiadomości z wyrokiem');
  db.prepare("DELETE FROM sprawy WHERE pozywajacy_id IN ('POWOD_A', 'PROKURATOR')").run();

  // ---------------------------------------------------------------------
  sekcja('Sąd: spłata wyroku, dodatkowe kary, uczestnicy');
  const edytowaneWyroki = [];
  const kanalWyroku = (id) => Object.assign(nowyKanal(id), {
    messages: { fetch: async (wid) => ({ edit: async (p) => edytowaneWyroki.push({ kanal: id, wid, tekst: JSON.stringify(p.components.map(c => c.toJSON())) }) }) },
  });
  kanalWyroku('WYR');
  kanalWyroku('LOGI_SAD');
  const logiSadPrzed = config.kanaly.logiSad;
  config.kanaly.logiSad = 'LOGI_SAD';
  const kanalSprawy = nowyKanal('KSPRAWY50');
  const dostepy = [];
  kanalSprawy.permissionOverwrites.edit = async (id, p) => dostepy.push({ id, p });
  db.prepare(`INSERT INTO sprawy (id, numer, pozywajacy_id, pozwany_typ, pozwany_wartosc, zarzut, opis, utworzona, sedzia_id, status, werdykt, kara,
    wyrok_wobec, wyrok_data, kanal_id, publikacja_data, wyrok_kanal_id, wyrok_wiadomosc_id, wyrok_log_id)
    VALUES (50, 'SNZ-2026-0050', 'P1', 'gracz', 'P2', 'z', 'o', 0, 'SEDZIA_OK', 'wyrok', 'winni', '10 diamentów', 'oboje', 1, 'KSPRAWY50', 1, 'WYR', 'W1', 'L1')`).run();
  const sprawa50 = () => db.prepare('SELECT * FROM sprawy WHERE id = 50').get();
  sprawdz((await sad.oznaczSplate(client, sprawa50(), 'OBCY', 'SEDZIA_OK')).blad?.includes('nie ma kary'), 'spłata osoby bez kary odrzucona');
  await sad.dodajKare(client, sprawa50(), 'WIDZ', '5 diamentów', 'przeszkadzał', 'SEDZIA_OK');
  sprawdz(kanalSprawy.wyslane.some(p => JSON.stringify(p.components.map(c => c.toJSON())).includes('Dodatkowa kara')), 'dodatkowa kara ogłoszona na kanale sprawy');
  sprawdz(db.prepare("SELECT 1 FROM ostrzezenia WHERE user_id = 'WIDZ' AND sprawa_id = 50").get(), 'dodatkowa kara w historii ostrzeżeń');
  await sad.dodajKare(client, sprawa50(), 'SWIADEK', '2 diamenty', 'spóźnienie', 'SEDZIA_OK', { doWarnow: false });
  sprawdz(!db.prepare("SELECT 1 FROM ostrzezenia WHERE user_id = 'SWIADEK'").get(), 'kara z do-warnow: nie — brak wpisu w ostrzeżeniach');
  sprawdz(db.prepare("SELECT 1 FROM sprawy_kary WHERE user_id = 'SWIADEK' AND sprawa_id = 50").get(), 'kara z do-warnow: nie — nadal zapisana przy sprawie');
  const komendaKary = require(path.join(KORZEN, 'commands/sprawa-dodaj-kare.js')).data.toJSON();
  const opcjaWarnow = (komendaKary.options || []).find(o => o.name === 'do-warnow');
  sprawdz(opcjaWarnow && opcjaWarnow.required === true, '/sprawa-dodaj-kare: opcja do-warnow jest obowiązkowa');
  db.prepare("DELETE FROM sprawy_kary WHERE user_id = 'SWIADEK'").run(); // nie wpływa na dalsze testy spłat
  const s1 = await sad.oznaczSplate(client, sprawa50(), 'P1', 'SEDZIA_OK');
  sprawdz(s1.stan && !s1.stan.splacona && s1.pozostali.length === 2, 'po spłacie jednej strony sprawa nie jest spłacona');
  await sad.oznaczSplate(client, sprawa50(), 'P2', 'SEDZIA_OK');
  const s3 = await sad.oznaczSplate(client, sprawa50(), 'WIDZ', 'SEDZIA_OK');
  sprawdz(s3.stan?.splacona, 'sprawa spłacona dopiero, gdy wszyscy wykonali kary');
  // Numery kar (#K) i spłat (#S), jak #id przy ostrzeżeniach
  const karyWyroku50 = db.prepare("SELECT * FROM sprawy_kary WHERE sprawa_id = 50 AND typ = 'wyrok' ORDER BY id").all();
  sprawdz(karyWyroku50.length === 2 && karyWyroku50.every(k => k.kara === '10 diamentów'), 'ID kar: kara z wyroku ma własny wiersz dla każdej strony');
  const zobow = Object.fromEntries(s3.stan.zobowiazani.map(z => [z.userId, z]));
  sprawdz(zobow.P1?.karyId.length === 1 && zobow.P2?.karyId.length === 1, 'ID kar: strony wyroku mają numer kary');
  const karaWidza = db.prepare("SELECT * FROM sprawy_kary WHERE user_id = 'WIDZ'").get();
  sprawdz(zobow.WIDZ?.karyId.includes(karaWidza.id) && karaWidza.typ === 'dodatkowa', 'ID kar: dodatkowa kara ma numer');
  sprawdz(db.prepare("SELECT powod FROM ostrzezenia WHERE user_id = 'WIDZ'").get().powod.includes(`#K${karaWidza.id}`), 'ID kar: numer kary w ostrzeżeniu');
  sprawdz(s1.splataId && s3.splataId && s3.splataId > s1.splataId, 'ID spłat: każda spłata dostaje kolejny numer');
  sprawdz(new Set(s3.stan.zobowiazani.map(z => z.splata.id)).size === 3, 'ID spłat: numery spłat są unikalne');
  const kartaZId = JSON.stringify(karty.kartaWyroku({ sprawa: sprawa50(), wykonanie: s3.stan }).components[0].toJSON());
  sprawdz(kartaZId.includes(`#K${karaWidza.id}`) && kartaZId.includes(`#S${s3.splataId}`), 'ID: karta wyroku pokazuje numery kar i spłat');
  sprawdz(logiOpisy.some(o => o?.includes(`#S${s3.splataId}`)), 'ID spłat: numer spłaty w logach sądu');
  sad.stanWykonania(sprawa50());
  sprawdz(db.prepare("SELECT COUNT(*) c FROM sprawy_kary WHERE sprawa_id = 50 AND typ = 'wyrok'").get().c === 2, 'ID kar: ponowny odczyt nie dubluje kar z wyroku');
  sprawdz((await sad.oznaczSplate(client, sprawa50(), 'P1', 'SEDZIA_OK')).blad?.includes('już spłacił'), 'nie da się oznaczyć spłaty dwa razy');
  const ostatniaKarta = edytowaneWyroki.filter(e => e.kanal === 'WYR').at(-1)?.tekst || '';
  sprawdz(ostatniaKarta.includes('sprawa spłacona') && ostatniaKarta.includes('<@P2>') && ostatniaKarta.includes('<@SEDZIA_OK>'), 'karta na #wyroki-sądowe pokazuje, kto spłacił');
  sprawdz(edytowaneWyroki.some(e => e.kanal === 'LOGI_SAD' && e.wid === 'L1'), 'karta wyroku w logach sądu też odświeżona');
  await sad.dodajUczestnika(client, sprawa50(), 'GOSC', 'SEDZIA_OK');
  sprawdz(dostepy.some(d => d.id === 'GOSC' && d.p.ViewChannel && d.p.SendMessages), '/sprawa-dodaj daje dostęp do kanału sprawy');
  const odpKomend = [];
  await wymagaj('commands/sprawa-splacona.js').execute({
    member: gracz, user: { id: 'GRACZ' }, channelId: 'KSPRAWY50', client, guild,
    options: { getString: () => null, getUser: () => ({ id: 'P1' }) },
    reply: async (p) => odpKomend.push(JSON.stringify(p.components[0].toJSON())),
  });
  sprawdz(odpKomend[0]?.includes('Brak uprawnień'), 'zwykły gracz nie oznaczy spłaty');
  config.kanaly.logiSad = logiSadPrzed;
  db.prepare('DELETE FROM sprawy WHERE id = 50').run();

  // ---------------------------------------------------------------------
  sekcja('Historia spraw sądowych (/historia-spraw)');
  await bezpiecznie('historia spraw', async () => {
    const hist = wymagaj('modules/historia-spraw.js');
    const wstaw = db.prepare(`INSERT INTO sprawy (id, numer, pozywajacy_id, pozwany_typ, pozwany_wartosc, zarzut, opis, utworzona,
      sedzia_id, status, werdykt, kara, wyrok_wobec, wyrok_data, wyrok_publiczny, zamknieta) VALUES (?, ?, ?, 'gracz', ?, ?, 'opis', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    // 901: H_POZ pozwany, wyrok, niepubliczna, zamknięta | 902: H_POZ pozywający, w toku
    wstaw.run(901, 'SNZ-2026-0901', 'H_POW', 'H_POZ', 'Kradzież', 1000, 'H_SED', 'zamknieta', 'winny', '5 diamentów', 'pozwany', 2000, 0, 3000);
    wstaw.run(902, 'SNZ-2026-0902', 'H_POZ', 'H_INNY', 'Obraza', 1100, 'H_SED', 'w_toku', null, null, null, null, 0, null);
    // 903: niepubliczna bez udziału H_POZ | 904: publiczna bez udziału H_POZ
    wstaw.run(903, 'SNZ-2026-0903', 'H_A', 'H_B', 'Prywatna', 1200, 'H_SED', 'wyrok', 'winny', '1 diament', 'pozwany', 2100, 0, null);
    wstaw.run(904, 'SNZ-2026-0904', 'H_C', 'H_D', 'Publiczna', 1300, 'H_SED2', 'wyrok', 'winny', '2 diamenty', 'pozwany', 2200, 1, null);
    for (let i = 905; i <= 908; i++) wstaw.run(i, `SNZ-2026-0${i}`, 'H_E', 'H_F', `Sprawa ${i}`, 1400 + i, 'H_SED', 'zlozona', null, null, null, null, 0, null);
    db.prepare("INSERT INTO sprawy_splaty (sprawa_id, user_id, oznaczyl, data, id) VALUES (901, 'H_POZ', 'H_SED', 2500, 900)").run();

    const tekstKarty = (k) => JSON.stringify(k.components[0].toJSON());
    const czlonekStaff = { id: 'H_STAFF', roles: { cache: new Map([['STAFF', 1]]) } };
    const czlonekGracz = { id: 'H_POZ', roles: { cache: new Map() } };

    // Administracja: filtr gracza obejmuje wszystkie jego role
    const kartaGracza = tekstKarty(hist.widokHistorii(czlonekStaff, { gracz: 'H_POZ', guildId: 'G' }));
    sprawdz(kartaGracza.includes('SNZ-2026-0901') && kartaGracza.includes('SNZ-2026-0902') && !kartaGracza.includes('SNZ-2026-0903'), 'historia: filtr gracza pokazuje jego sprawy');
    sprawdz(kartaGracza.includes('razem: 2'), 'historia: licznik spraw gracza');
    sprawdz(kartaGracza.includes('_pozwany_') && kartaGracza.includes('_pozywający_'), 'historia: rola gracza przy każdej sprawie');
    sprawdz(kartaGracza.includes('**Kary:** 1') && kartaGracza.includes('spłacone: 1'), 'historia: podsumowanie kar i spłat gracza');
    sprawdz(kartaGracza.includes('✅ spłacona'), 'historia: stan spłaty wyroku na liście');

    // Filtr sędziego + stronicowanie (5 na stronę)
    const kartaSedziego = tekstKarty(hist.widokHistorii(czlonekStaff, { sedzia: 'H_SED', guildId: 'G' }));
    sprawdz(kartaSedziego.includes('razem: 7') && kartaSedziego.includes('strona 1 z 2'), 'historia: filtr sędziego i stronicowanie');
    sprawdz(kartaSedziego.includes('hspr:str:-:H_SED:wszystkie:2'), 'historia: przycisk następnej strony zachowuje filtry');
    const zakonczone = tekstKarty(hist.widokHistorii(czlonekStaff, { sedzia: 'H_SED', status: 'zakonczone', guildId: 'G' }));
    sprawdz(zakonczone.includes('razem: 2'), 'historia: filtr statusu „zakończone”');

    // Zwykły gracz widzi tylko swoje sprawy
    const kartaWlasna = tekstKarty(hist.widokHistorii(czlonekGracz, { gracz: 'H_A', sedzia: 'H_SED', guildId: 'G' }));
    sprawdz(kartaWlasna.includes('razem: 2') && !kartaWlasna.includes('SNZ-2026-0903'), 'historia: gracz bez uprawnień widzi tylko swoje sprawy');
    sprawdz(kartaWlasna.includes('tylko sprawy, w których'), 'historia: gracz widzi informację o ograniczeniu');
    sprawdz(hist.widokSzczegolow(czlonekGracz, hist.q.poId.get(903), { guildId: 'G' }).blad, 'historia: gracz nie zobaczy cudzej niepublicznej sprawy');
    sprawdz(!hist.widokSzczegolow(czlonekGracz, hist.q.poId.get(904), { guildId: 'G' }).blad, 'historia: gracz zobaczy publiczny wyrok');

    // Szczegóły: numery kar i spłat
    const szcz = tekstKarty(hist.widokSzczegolow(czlonekStaff, hist.q.poId.get(901), { guildId: 'G' }));
    sprawdz(szcz.includes('Sprawa SNZ-2026-0901') && szcz.includes('#K') && szcz.includes('#S900') && szcz.includes('Zamknięta'), 'historia: szczegóły z karami #K, spłatą #S i datami');

    // Przyciski i select (komponenty)
    const zaktualizowane = [];
    const komponent = (customId, values = []) => ({
      customId, values, member: czlonekStaff, guild: { id: 'G' },
      update: async (p) => zaktualizowane.push(tekstKarty(p)),
      reply: async (p) => zaktualizowane.push(`REPLY ${tekstKarty(p)}`),
    });
    await znajdz('hspr:str')(komponent('hspr:str:-:H_SED:wszystkie:2'));
    sprawdz(zaktualizowane.at(-1)?.includes('strona 2 z 2'), 'historia: przycisk zmienia stronę');
    await znajdz('hspr:szcz')(komponent('hspr:szcz:-:H_SED:wszystkie:2', ['901']));
    sprawdz(zaktualizowane.at(-1)?.includes('Sprawa SNZ-2026-0901') && zaktualizowane.at(-1).includes('hspr:str:-:H_SED:wszystkie:2'), 'historia: wybór sprawy pokazuje szczegóły z powrotem do listy');

    // Komenda: numer i blokada cudzej historii dla gracza
    const komenda = wymagaj('commands/historia-spraw.js');
    const odp = [];
    const opcje = (o) => ({ getString: (n) => o[n] ?? null, getUser: (n) => (o[n] ? { id: o[n] } : null) });
    await komenda.execute({ member: czlonekStaff, user: { id: 'H_STAFF' }, guild: { id: 'G' }, options: opcje({ numer: 'snz-2026-0904' }), reply: async (p) => odp.push(tekstKarty(p)) });
    sprawdz(odp.at(-1)?.includes('Sprawa SNZ-2026-0904'), '/historia-spraw numer: szczegóły sprawy (bez względu na wielkość liter)');
    await komenda.execute({ member: czlonekGracz, user: { id: 'H_POZ' }, guild: { id: 'G' }, options: opcje({ gracz: 'H_A' }), reply: async (p) => odp.push(tekstKarty(p)) });
    sprawdz(odp.at(-1)?.includes('Brak uprawnień'), '/historia-spraw: gracz nie przegląda cudzej historii');
    const json = komenda.data.toJSON();
    sprawdz(json.name === 'historia-spraw' && json.options.every(o => !o.required), '/historia-spraw: wszystkie opcje opcjonalne');

    db.prepare('DELETE FROM sprawy WHERE id BETWEEN 901 AND 908').run();
    db.prepare('DELETE FROM sprawy_splaty WHERE sprawa_id BETWEEN 901 AND 908').run();
    db.prepare('DELETE FROM sprawy_kary WHERE sprawa_id BETWEEN 901 AND 908').run();
  });

  // ---------------------------------------------------------------------
  sekcja('List gończy: zgłoszenie zatrzymania z dowodem');
  const plik = { name: 'film.mp4', url: 'https://cdn.discordapp.com/x/film.mp4', size: 50 * 1024 * 1024, contentType: 'video/mp4' };
  const przed = kanaly.size;
  await bezpiecznie('zgłoszenie zatrzymania', () => znajdz('list:zglos-modal:1')(atrapa('list:zglos-modal:1', gracz, {
    user: { id: 'LOWCA', username: 'lowca' },
    fields: {
      getTextInputValue: (id) => ({ opis: 'Złapałem go przy spawnie o 20:00', link: 'https://youtu.be/abc' })[id] || '',
      getUploadedFiles: () => new Collection([['1', plik]]),
    },
  })));
  const zgl = db.prepare('SELECT * FROM listy_zgloszenia WHERE zglaszajacy_id = ?').get('LOWCA');
  sprawdz(zgl && zgl.kanal_id && kanaly.size === przed + 1, 'powstał kanał zgłoszenia dla administracji');
  sprawdz(zgl && zgl.link === 'https://youtu.be/abc', 'zapisano link do nagrania');
  const kartaZgl = zgl && kanaly.get(zgl.kanal_id).wyslane.find(p => p.components && JSON.stringify(p.components[0].toJSON()).includes('list:zgl:ok'));
  sprawdz(kartaZgl && JSON.stringify(kartaZgl.components[0].toJSON()).includes(`list:zgl-dodaj:${zgl.id}`), 'karta zgłoszenia ma przycisk „Dodaj zgłaszającego”');
  await bezpiecznie('dodanie zgłaszającego', () => znajdz(`list:zgl-dodaj:${zgl.id}`)(atrapa(`list:zgl-dodaj:${zgl.id}`, staff, { channel: kanaly.get(zgl.kanal_id) })));
  sprawdz(db.prepare('SELECT zglaszajacy_dodany FROM listy_zgloszenia WHERE id = ?').get(zgl.id).zglaszajacy_dodany === 1, 'zgłaszający dodany do kanału');
  await bezpiecznie('zatwierdzenie', () => znajdz(`list:zgl:ok:${zgl.id}`)(atrapa(`list:zgl:ok:${zgl.id}`, staff, { channel: kanaly.get(zgl.kanal_id) })));
  sprawdz(db.prepare('SELECT status FROM listy_goncze WHERE id = 1').get().status === 'zrealizowany', 'list zrealizowany po zatwierdzeniu');

  // ---------------------------------------------------------------------
  sekcja('List gończy: edycja i zamykanie tylko staff / lider państwa');
  db.prepare("INSERT INTO listy_goncze (id, nick, powod, nagroda, wystawca_id, wystawca_panstwo_id, status, utworzony) VALUES (20, 'Cel', 'Stary powód', '5 dia', 'KROL', 1, 'aktywny', 0)").run();
  const lider = (id) => ({ id, roles: { cache: new Map([['LIDER', 1]]) } });
  const zwykly = { id: 'KROL_ZWYKLY', roles: { cache: new Map() } };
  const modaleListu = modale.length;
  await znajdz('list:edytuj:20')(atrapa('list:edytuj:20', lider('KROL2'), { user: { id: 'KROL2' } }));
  await znajdz('list:edytuj:20')(atrapa('list:edytuj:20', zwykly, { user: { id: 'KROL_ZWYKLY' } }));
  sprawdz(modale.length === modaleListu, 'lider innego państwa i zwykły gracz nie mogą edytować');
  await znajdz('list:edytuj:20')(atrapa('list:edytuj:20', lider('KROL'), { user: { id: 'KROL' } }));
  sprawdz(modale.length === modaleListu + 1, 'lider państwa wystawcy może edytować');
  await znajdz('list:zamknij:20')(atrapa('list:zamknij:20', lider('KROL2'), { user: { id: 'KROL2' } }));
  sprawdz(db.prepare('SELECT status FROM listy_goncze WHERE id = 20').get().status === 'aktywny', 'lider innego państwa nie zamknie listu');
  logiOpisy.length = 0;
  await znajdz('list:edytuj-modal:20')(atrapa('list:edytuj-modal:20', staff, {
    user: { id: 'STAFFER' },
    fields: { getTextInputValue: (id) => ({ powod: 'Nowy powód', nagroda: '10 dia', dni: '7' })[id] },
  }));
  const logEdycji = logiOpisy.join('\n');
  sprawdz(/Stary powód[\s\S]*→ Nowy powód/.test(logEdycji) && /5 dia[\s\S]*→ 10 dia/.test(logEdycji) && /bez limitu czasu[\s\S]*→ do <t:/.test(logEdycji),
    'log edycji pokazuje zmiany „przed → po”');
  await znajdz('list:zamknij:20')(atrapa('list:zamknij:20', staff, { user: { id: 'STAFFER' } }));
  sprawdz(db.prepare('SELECT status FROM listy_goncze WHERE id = 20').get().status === 'zrealizowany', 'staff zamyka list');

  // ---------------------------------------------------------------------
  sekcja('List gończy: edycja dołożonych nagród');
  db.prepare("INSERT INTO listy_goncze (id, nick, powod, wystawca_id, wystawca_panstwo_id, status, utworzony) VALUES (21, 'Cel2', 'x', 'KROL', 1, 'aktywny', 0)").run();
  const idA = db.prepare("INSERT INTO listy_nagrody (list_id, user_id, nagroda, data) VALUES (21, 'GRACZ_A', '5 diamentów', 0)").run().lastInsertRowid;
  const idB = db.prepare("INSERT INTO listy_nagrody (list_id, user_id, nagroda, data) VALUES (21, 'GRACZ_B', 'stack żelaza', 0)").run().lastInsertRowid;
  const kartaZNagrodami = JSON.stringify(wymagaj('modules/listy-goncze.js').kartaListuDoWiadomosci(db.prepare('SELECT * FROM listy_goncze WHERE id = 21').get()).components[0].toJSON());
  sprawdz(kartaZNagrodami.includes('list:nagrody-edytuj:21'), 'karta listu ma przycisk „Edytuj nagrody”');
  const graczA = { id: 'GRACZ_A', roles: { cache: new Map() } };
  const odpowiedziA = [];
  await znajdz('list:nagrody-edytuj:21')(atrapa('list:nagrody-edytuj:21', graczA, {
    user: { id: 'GRACZ_A' }, reply: async (p) => odpowiedziA.push(JSON.stringify(p.components[0].toJSON())),
  }));
  sprawdz(odpowiedziA[0]?.includes('Brak uprawnień'), 'dokładający nie może edytować nawet swojej nagrody');
  await znajdz('list:nagroda-edycja-modal')(atrapa(`list:nagroda-edycja-modal:${idA}`, graczA, {
    user: { id: 'GRACZ_A' }, fields: { getTextInputValue: () => '' },
  }));
  sprawdz(db.prepare('SELECT nagroda FROM listy_nagrody WHERE id = ?').get(idA)?.nagroda === '5 diamentów', 'dokładający nie usunie swojej nagrody');
  const opcjeStaff = [];
  await znajdz('list:nagrody-edytuj:21')(atrapa('list:nagrody-edytuj:21', staff, {
    user: { id: 'STAFFER' }, reply: async (p) => opcjeStaff.push(JSON.stringify(p.components[0].toJSON())),
  }));
  sprawdz(opcjeStaff[0]?.includes('5 diamentów') && opcjeStaff[0]?.includes('stack żelaza'), 'administracja widzi wszystkie nagrody');
  logiOpisy.length = 0;
  await znajdz('list:nagroda-edycja-modal')(atrapa(`list:nagroda-edycja-modal:${idA}`, staff, {
    user: { id: 'STAFFER' }, fields: { getTextInputValue: () => '10 diamentów' },
  }));
  sprawdz(db.prepare('SELECT nagroda FROM listy_nagrody WHERE id = ?').get(idA).nagroda === '10 diamentów', 'administracja zmienia nagrodę');
  sprawdz(/5 diamentów[\s\S]*→ 10 diamentów/.test(logiOpisy.join('\n')), 'log zmiany nagrody „przed → po”');
  await znajdz('list:nagroda-edycja-modal')(atrapa(`list:nagroda-edycja-modal:${idB}`, staff, {
    user: { id: 'STAFFER' }, fields: { getTextInputValue: () => '' },
  }));
  sprawdz(!db.prepare('SELECT 1 FROM listy_nagrody WHERE id = ?').get(idB), 'administracja usuwa nagrodę (puste pole)');

  sekcja('List gończy: dołożenie nagrody wymaga potwierdzenia');
  const liczNagrody = () => db.prepare('SELECT COUNT(*) c FROM listy_nagrody WHERE list_id = 21').get().c;
  const przedDolozeniem = liczNagrody();
  const potwierdzenia = [];
  const dolozModal = () => znajdz('list:nagroda-modal:21')(atrapa('list:nagroda-modal:21', graczA, {
    user: { id: 'GRACZ_A' }, fields: { getTextInputValue: () => 'zestaw netherite' },
    reply: async (p) => potwierdzenia.push(JSON.stringify(p.components[0].toJSON())),
  }));
  await dolozModal();
  sprawdz(liczNagrody() === przedDolozeniem, 'sam formularz nie dokłada nagrody');
  sprawdz(potwierdzenia[0]?.includes('nieodwracalne') && potwierdzenia[0]?.includes('list:nagroda-potw:'), 'pokazuje się ostrzeżenie z potwierdzeniem');
  const token = potwierdzenia[0].match(/list:nagroda-potw:([a-z0-9]+)/)[1];
  await znajdz(`list:nagroda-potw:${token}`)(atrapa(`list:nagroda-potw:${token}`, gracz, { user: { id: 'OBCY' } }));
  sprawdz(liczNagrody() === przedDolozeniem, 'cudze potwierdzenie nie działa');
  await dolozModal();
  const token2 = potwierdzenia[1].match(/list:nagroda-potw:([a-z0-9]+)/)[1];
  await znajdz(`list:nagroda-anuluj:${token2}`)(atrapa(`list:nagroda-anuluj:${token2}`, graczA, { user: { id: 'GRACZ_A' } }));
  await znajdz(`list:nagroda-potw:${token2}`)(atrapa(`list:nagroda-potw:${token2}`, graczA, { user: { id: 'GRACZ_A' } }));
  sprawdz(liczNagrody() === przedDolozeniem, 'anulowanie nie dokłada nagrody');
  await dolozModal();
  const token3 = potwierdzenia[2].match(/list:nagroda-potw:([a-z0-9]+)/)[1];
  await znajdz(`list:nagroda-potw:${token3}`)(atrapa(`list:nagroda-potw:${token3}`, graczA, { user: { id: 'GRACZ_A' } }));
  sprawdz(liczNagrody() === przedDolozeniem + 1, 'potwierdzenie dokłada nagrodę');

  // ---------------------------------------------------------------------
  sekcja('Ochrona logów: usunięty log wraca, sprawca traci rangi');
  const ochrona = wymagaj('modules/ochrona-logow.js');
  const dm = [];
  const kanalLogow = kanaly.get('LOGI');
  kanalLogow.guild = guild;
  kanalLogow.client = client;
  const wiadomoscLogu = (id) => ({
    id, guild, client, channelId: 'LOGI', channel: kanalLogow, author: { id: 'BOT' }, flags: { bitfield: 32768 },
    content: '', attachments: new Collection(), components: karty.kartaInfo({ tytul: 'Ważny log', opis: 'x' }).components,
  });
  let wpisyAudytu = [];
  guild.ownerId = 'WLASCICIEL';
  guild.name = 'SNZ';
  guild.fetchAuditLogs = async () => ({ entries: new Collection(wpisyAudytu.map(w => [w.id, w])) });
  guild.members.me = { roles: { highest: { position: 50 } } };
  const roleAdmina = new Collection([['R_ADMIN', { id: 'R_ADMIN', name: 'Admin', position: 10, managed: false }], ['G', { id: 'G', name: '@everyone', position: 0 }]]);
  const zdarzeniaAdmina = [];
  guild.members.fetch = async (id) => ({
    id, roles: { cache: roleAdmina, remove: async (ids) => zdarzeniaAdmina.push(`role-:${ids}`) },
    timeout: async (ms) => zdarzeniaAdmina.push(`mute:${ms}`),
  });
  client.users.fetch = async (id) => ({ send: async () => dm.push(id) });
  await ochrona.zapamietajLiczniki(guild);
  await ochrona.zapamietaj(wiadomoscLogu('LOG1'));
  sprawdz(ochrona.czyChroniona('LOG1'), 'kopia logu zapisana');
  wpisyAudytu = [{ id: 'A1', executorId: 'ADMIN', targetId: 'BOT', extra: { channel: { id: 'LOGI' }, count: 1 }, createdTimestamp: Date.now() }];
  const przedOdtworzeniem = kanalLogow.wyslane.length;
  await wymagaj('events/messageDelete.js').execute(wiadomoscLogu('LOG1'));
  const odtworzony = kanalLogow.wyslane[przedOdtworzeniem];
  sprawdz(odtworzony && JSON.stringify(odtworzony.components).includes('Przywrócony log') && JSON.stringify(odtworzony.components).includes('Ważny log'), 'usunięty log wrócił na kanał');
  sprawdz(zdarzeniaAdmina.includes('role-:R_ADMIN') && zdarzeniaAdmina.includes(`mute:${config.ochronaLogow.wyciszenieMs}`), 'sprawca stracił rangi i dostał wyciszenie');
  sprawdz(dm.includes('ADMIN') && dm.includes('WLASCICIEL') && dm.includes('TECHNIK'), 'wiadomości do sprawcy, właściciela i technika');
  sprawdz(db.prepare("SELECT role FROM odebrane_role WHERE user_id = 'ADMIN'").get()?.role === '["R_ADMIN"]', 'odebrane role zapisane do przywrócenia');
  // Właściciel może usuwać logi - log wraca, ale bez kary
  zdarzeniaAdmina.length = 0;
  await ochrona.zapamietaj(wiadomoscLogu('LOG2'));
  wpisyAudytu = [{ id: 'A2', executorId: 'WLASCICIEL', targetId: 'BOT', extra: { channel: { id: 'LOGI' }, count: 1 }, createdTimestamp: Date.now() }];
  const przed2 = kanalLogow.wyslane.length;
  await wymagaj('events/messageDelete.js').execute(wiadomoscLogu('LOG2'));
  sprawdz(kanalLogow.wyslane.length === przed2 + 1 && zdarzeniaAdmina.length === 0, 'właściciel: log wraca, bez kary');
  // Masowe usunięcie
  await ochrona.zapamietaj(wiadomoscLogu('LOG3'));
  await ochrona.zapamietaj(wiadomoscLogu('LOG4'));
  wpisyAudytu = [{ id: 'B1', executorId: 'ADMIN2', targetId: 'LOGI', extra: { count: 2 }, createdTimestamp: Date.now() }];
  const przed3 = kanalLogow.wyslane.length;
  await wymagaj('events/messageDeleteBulk.js').execute(new Collection([['LOG3', wiadomoscLogu('LOG3')], ['LOG4', wiadomoscLogu('LOG4')]]), kanalLogow);
  sprawdz(kanalLogow.wyslane.length >= przed3 + 2 && zdarzeniaAdmina.includes('role-:R_ADMIN'), 'masowe usunięcie: logi wracają, sprawca ukarany');

  // ---------------------------------------------------------------------
  sekcja('Rekrutacja (/recru)');
  await bezpiecznie('rekrutacja', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const rekrutacja = wymagaj('modules/rekrutacja.js');
    const kanalyRek = new Collection();
    const edytowane = [];
    let nr = 0;
    const gildia = {
      id: 'GILDIA',
      client: { user: { id: 'BOT' } },
      roles: { cache: new Collection([['STAFF', {}]]) },
      // Bot nie ma MuteMembers - overwrite nie może go przyznać
      members: { me: { permissions: { has: (p) => p !== PermissionFlagsBits.MuteMembers && p !== PermissionFlagsBits.Administrator } } },
      channels: {
        cache: kanalyRek,
        create: async (o) => {
          const k = {
            id: `REK${++nr}`, name: o.name, type: o.type, parentId: o.parent || null, opcje: o,
            delete: async () => { kanalyRek.delete(k.id); },
            permissionOverwrites: { edit: async (id, p) => edytowane.push({ kanal: k.id, id, p }) },
          };
          kanalyRek.set(k.id, k);
          return k;
        },
      },
    };
    const wynik = await rekrutacja.stworz(gildia, 'AUTOR');
    sprawdz(!wynik.blad && wynik.poczekalnia && wynik.pokoj, `/recru stworz tworzy kanały (${wynik.blad})`);
    const ow = (k) => k.opcje.permissionOverwrites;
    sprawdz(ow(wynik.poczekalnia).find(o => o.id === 'GILDIA').deny.includes(PermissionFlagsBits.Speak), 'poczekalnia: @everyone nie może mówić');
    sprawdz(ow(wynik.pokoj).find(o => o.id === 'GILDIA').deny.includes(PermissionFlagsBits.ViewChannel), 'kanał rekrutacji ukryty dla @everyone');
    sprawdz(ow(wynik.pokoj).some(o => o.id === 'STAFF') && !ow(wynik.pokoj).some(o => o.id === 'LIDER'), 'pominięta rola, której nie ma na serwerze');
    sprawdz(!ow(wynik.pokoj).some(o => o.allow?.includes(PermissionFlagsBits.MuteMembers)), 'brak uprawnień, których bot nie ma');
    sprawdz((await rekrutacja.stworz(gildia, 'AUTOR')).blad === 'już trwa', 'druga rekrutacja blokowana');

    const kandydat = { id: 'KANDYDAT', user: { bot: false }, roles: { cache: new Map() }, permissions: { has: () => false }, voice: { setMute: async () => {} } };
    await rekrutacja.obsluzZmianeStanuGlosowego(
      { channelId: wynik.poczekalnia.id, member: kandydat },
      { channelId: wynik.pokoj.id, channel: wynik.pokoj, member: kandydat, serverMute: false });
    sprawdz(edytowane.some(e => e.kanal === wynik.pokoj.id && e.id === 'KANDYDAT' && e.p.Speak), 'przeniesiony kandydat może mówić');

    const usuniecie = await rekrutacja.usun(gildia, 'admin');
    sprawdz(!usuniecie.bledy.length && kanalyRek.size === 0, '/recru usun kasuje poczekalnię, kanał i kategorię');
    sprawdz((await rekrutacja.usun(gildia, 'admin')).nic, 'po usunięciu brak aktywnej rekrutacji');
  });

  // ---------------------------------------------------------------------
  sekcja('Update-log');
  await bezpiecznie('update-log', async () => {
    const aktualizacje = wymagaj('aktualizacje.js');
    const idki = aktualizacje.map(a => a.id);
    sprawdz(new Set(idki).size === idki.length, 'aktualizacje.js: unikalne id');
    sprawdz(aktualizacje.every(a => a.id && a.tytul && a.data && (a.dodano?.length || a.naprawiono?.length) && a.opis), 'aktualizacje.js: każdy wpis ma tytuł, datę, zmiany i opis');
    const updateLog = wymagaj('modules/update-log.js');
    const przed = wyslaneWyslij.length;
    const wyslane = await updateLog.opublikujNowe({});
    sprawdz(wyslane === aktualizacje.length && wyslaneWyslij[przed]?.kanal === config.kanaly.updateLog, 'nowe wpisy trafiają na kanał update-log');
    sprawdz(await updateLog.opublikujNowe({}) === 0, 'wpis publikowany tylko raz');
  });

  // ---------------------------------------------------------------------
  console.log(`\n${testy - bledy}/${testy} sprawdzeń OK`);
  process.exit(bledy ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
