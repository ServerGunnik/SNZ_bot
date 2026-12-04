const fs = require('fs');
const path = require('path');
const { Collection } = require('discord.js');

function zaladujKomendy(client) {
  client.commands = new Collection();
  const katalog = path.join(__dirname, '..', 'commands');
  if (!fs.existsSync(katalog)) return;

  for (const plik of fs.readdirSync(katalog).filter(f => f.endsWith('.js'))) {
    const komenda = require(path.join(katalog, plik));
    if (komenda?.data?.name && typeof komenda.execute === 'function') {
      client.commands.set(komenda.data.name, komenda);
      console.log(`[commands] załadowano /${komenda.data.name}`);
    } else {
      console.warn(`[commands] pominięto ${plik}: brak data/execute`);
    }
  }
}

// Przy starcie bot sam wysyła listę komend do Discorda, więc nowe komendy (np. /recru panel)
// pojawiają się po samym wgraniu kodu i restarcie - bez ręcznego `npm run deploy`.
async function zarejestrujKomendy(client, guildId) {
  if (!guildId) {
    console.warn('[commands] brak GUILD_ID w .env - pomijam rejestrację komend w Discordzie');
    return null;
  }
  const lista = [...client.commands.values()].map(k => k.data.toJSON());
  const wynik = await client.application.commands.set(lista, guildId);
  console.log(`[commands] zarejestrowano w Discordzie ${wynik.size} komend`);
  return wynik;
}

module.exports = { zaladujKomendy, zarejestrujKomendy };
