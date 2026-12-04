const { ActivityType } = require('discord.js');

module.exports = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    console.log(`Zalogowano jako ${client.user.tag}`);
    console.log(`[SNZ] Wersja kodu: ${require('../utils/wersja.js').wersjaKodu()}`);
    client.user.setPresence({
      activities: [{ name: 'Sojusz Narodów Zjednoczonych', type: ActivityType.Watching }],
      status: 'online',
    });

    await require('../handlers/commandHandler.js')
      .zarejestrujKomendy(client, require('../config.js').guildId)
      .catch((e) => console.error('[ready] rejestracja komend', e));

    // Zaplanuj cykliczne zadania
    const { uruchomZadaniaCykliczne } = require('../modules/listy-goncze.js');
    uruchomZadaniaCykliczne(client);
    require('../modules/listy-goncze.js').odswiezKartyZgloszen(client)
      .catch((e) => console.error('[ready] karty zgłoszeń', e));
    require('../modules/tickety.js').uruchomZadaniaTicketow(client);
    require('../modules/kopie.js').uruchomKopie();
    require('../modules/ochrona-logow.js').uruchomOchrone(client);
    require('../modules/ochrona-kanalow.js').uruchomOchrone(client);
    require('../modules/ankiety.js').uruchomCyklZamykania(client);
    require('../modules/blokady.js').uruchomBlokady();
    require('../modules/blokada-botow.js').sprawdzPoUruchomieniu(client)
      .catch((e) => console.error('[ready] blokada botów', e));
    require('../modules/update-log.js').opublikujNowe(client)
      .catch((e) => console.error('[ready] update-log', e));
    await require('../modules/wolanie-moda.js').przywrocWezwania(client)
      .catch((e) => console.error('[ready] przywracanie wezwań', e));
  },
};
