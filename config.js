/* ============================================================
 *  NOBRE BARBER · configuração do site (vale pras duas páginas:
 *  index.html do cliente e barbeiro.html do barbeiro)
 * ============================================================ */
var NOBRE_CONFIG = {
  // URL do App da Web do Apps Script (termina em /exec)
  API_URL: 'https://script.google.com/macros/s/AKfycbzaYVrtK6A7s3t9iw1FujQCi6sh5VC12MNHzXptN_UQBhMWnmZj5cGYlLkoxdhkTgz89w/exec',

  // Plano B: WhatsApp do barbeiro usado só se a API nem responder
  // (normalmente o número vem do servidor). 55 + DDD + número.
  WHATSAPP_PLANO_B: '5585986050735',

  // Dia que fecha mais cedo: 'dia': 'último horário'. Os horários depois disso somem do site.
  ULTIMO_HORARIO_DIA: { '30/12': '18:30' },
};
