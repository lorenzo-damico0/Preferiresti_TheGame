# Preferiresti_TheGame
fezzone the king
viva ZODIAC


## Statistiche

- `js/stats.js`: diario locale, micro-domande, grafici del profilo, invio dei dati (solo con consenso).
- `api/stats.js`: Vercel Function che salva gli eventi e calcola la classifica globale.

### Attivazione (una volta sola)

1. Vercel → progetto → Storage → collega un database **Upstash Redis** (imposta da solo `KV_REST_API_URL` e `KV_REST_API_TOKEN`).
2. Aggiungi la variabile `ADMIN_TOKEN` con una stringa lunga e casuale.
3. Rifai il deploy.

Senza database il gioco funziona lo stesso: statistiche personali sì, raccolta dati e classifica globale no.

### Scaricare i dati

    curl -H "Authorization: Bearer $ADMIN_TOKEN" "https://TUO-DOMINIO/api/stats?export=1"

Se `next` non è `null`, ripeti con `&cursor=<next>` per la pagina successiva.

| Evento | Contenuto |
|---|---|
| `vote` | voce scelta e scartata (`w`, `l`), tempo, lato, modalità focus |
| `skip` / `save` | coppia saltata / preferito aggiunto o tolto |
| `reason` | perché ha scelto |
| `answer` | età, stile, lavoro, casa, 500 € extra, zona, come ci ha trovato |
| `session` | tipo di dispositivo, confronti già fatti |
