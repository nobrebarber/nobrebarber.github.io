/* ============================================================
 *  NOBRE BARBER · Agendamento de fim de ano (site)
 *
 *  Este arquivo conversa com o Google Apps Script (a "API"):
 *    - busca os horários ocupados       GET  ?acao=agenda
 *    - cria a reserva e recebe o Pix    POST {acao:"reservar"}
 *    - "Já paguei" (vira PAGO)          POST {acao:"comprovante"}
 *    - cancelar                         POST {acao:"cancelar"}
 *    - consulta o status da reserva     GET  ?acao=status&id=...
 *
 *  Preço, sinal, chave Pix e WhatsApp do barbeiro vêm do servidor.
 *  A URL da API fica no config.js.
 *  Plano B: se o servidor falhar ou demorar, aparece "Agendar pelo WhatsApp".
 * ============================================================ */
(function () {
  'use strict';

  // A URL da API e o WhatsApp do Plano B ficam no config.js (vale pra esta página e pra barbeiro.html)
  var CFG = window.NOBRE_CONFIG || {};
  var API_URL = CFG.API_URL || 'PREENCHER';
  var WHATSAPP_PLANO_B = CFG.WHATSAPP_PLANO_B || '';

  var KEY = 'nobre-reserva-v2';        // onde a reserva fica salva no celular (v2: descarta QRs com a chave Pix antiga)
  var ATUALIZA_AGENDA_MS = 20000;      // recarrega os horários a cada 20 s
  var ATUALIZA_STATUS_MS = 30000;      // confere o status da reserva a cada 30 s
  var TEMPO_LIMITE_MS = 35000;         // desiste de esperar o servidor depois disso
  var LENTO_MS = 8000;                 // carregando há mais que isso: mostra o Plano B
  var MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  var SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  var SEMANA_CURTA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  var ANO = 2026;

  var $ = function (id) { return document.getElementById(id); };
  var dados = null;                    // resposta do ?acao=agenda
  var relogio = 0;                     // diferença entre o relógio do servidor e o do celular
  var sel = { dia: null, servico: 'degrade', horario: null };
  var semResposta = null;              // horário que tentei reservar e a resposta se perdeu (pode já ser meu)
  try { localStorage.removeItem('nobre-reserva-v1'); } catch (e) { }  // apaga ticket antigo (QR com a chave Pix antiga)
  var reserva = lerReserva();          // reserva deste celular (ou null)

  // ---------- Utilidades ----------
  function brl(v) { return 'R$ ' + Number(v).toFixed(2).replace('.', ','); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function agora() { return Date.now() + relogio; }
  function infoDia(diaMes) {         // '22/12' -> {num:22, curto:'Ter', longo:'terça', mes:'dezembro'}
    var p = diaMes.split('/'), d = new Date(ANO, Number(p[1]) - 1, Number(p[0]));
    return { num: Number(p[0]), curto: SEMANA_CURTA[d.getDay()], longo: SEMANA[d.getDay()], mes: MESES[d.getMonth()] };
  }
  function minutos(hhmm) { var p = hhmm.split(':'); return Number(p[0]) * 60 + Number(p[1]); }
  // Duração de cada atendimento: vem do servidor (40 min). Se não vier, calcula pela diferença entre os horários.
  function duracao() {
    if (dados && dados.intervalo) return dados.intervalo;
    if (dados && dados.horarios && dados.horarios.length > 1) return minutos(dados.horarios[1]) - minutos(dados.horarios[0]);
    return 40;
  }
  function horaFim(hhmm) { var m = minutos(hhmm) + duracao(); return String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
  function servicoPorId(id) { return (dados ? dados.servicos : []).filter(function (s) { return s.id === id; })[0]; }
  function diaDados(d) { return dados.dias.filter(function (x) { return x.dia === d; })[0]; }

  var tt;
  function toast(t) { $('toastTxt').textContent = t; $('toast').classList.add('show'); clearTimeout(tt); tt = setTimeout(function () { $('toast').classList.remove('show'); }, 3600); }

  // ---------- Guardar a reserva no celular ----------
  // Assim, se o cliente fechar e abrir o link de novo, o ticket continua lá.
  // Nomes de status de versões antigas viram PAGO
  function normStatus(st) { return { 'COMPROVANTE ENVIADO': 'PAGO', 'CONFIRMADO': 'PAGO', 'PAGO - CONFERIR': 'PAGO' }[st] || st; }
  function lerReserva() {
    try { var r = JSON.parse(localStorage.getItem(KEY)) || null; if (r) r.status = normStatus(r.status); return r; } catch (e) { return null; }
  }
  function salvarReserva() { try { if (reserva) localStorage.setItem(KEY, JSON.stringify(reserva)); else localStorage.removeItem(KEY); } catch (e) { } }
  function reservaAtiva() { return reserva && ['PENDENTE', 'PAGO'].indexOf(reserva.status) >= 0 ? reserva : null; }

  // ---------- Conversa com a API ----------
  // fetch com tempo limite: se o servidor travar, o site não fica esperando pra sempre
  function buscar(url, opcoes) {
    var ctrl = window.AbortController ? new AbortController() : null, t;
    if (ctrl) { opcoes.signal = ctrl.signal; t = setTimeout(function () { ctrl.abort(); }, TEMPO_LIMITE_MS); }
    return fetch(url, opcoes).then(function (r) { clearTimeout(t); return r.json(); }, function (e) { clearTimeout(t); throw e; });
  }
  function apiGet(params) {
    var q = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
    return buscar(API_URL + '?' + q + '&_=' + Date.now(), {});
  }
  function apiPost(body, keepalive) {
    // text/plain evita o "preflight" de CORS, que o Apps Script não aceita
    return buscar(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), keepalive: !!keepalive });
  }

  // ---------- Plano B: agendar pelo WhatsApp ----------
  function numeroBarbeiro() {
    var n = (dados && dados.whatsapp) || '';
    try { if (n) localStorage.setItem(KEY + '-whats-barbeiro', n); else n = localStorage.getItem(KEY + '-whats-barbeiro') || ''; } catch (e) { }
    return n || WHATSAPP_PLANO_B;
  }
  function linkPlanoB() {
    var s = servicoPorId(sel.servico), linhas = ['Olá! Quero agendar um horário na Nobre Barber ✂️'];
    if (nome.value.trim()) linhas.push('Nome: ' + nome.value.trim());
    if (sel.dia) linhas.push('Dia: ' + sel.dia + (sel.horario ? ' às ' + sel.horario : ''));
    if (s) linhas.push('Serviço: ' + s.nome);
    linhas.push('(O site estava lento, por isso mandei por aqui.)');
    return 'https://wa.me/' + numeroBarbeiro() + '?text=' + encodeURIComponent(linhas.join('\n'));
  }
  function mostrarPlanoB() {
    ['planB', 'ctaPlanB'].forEach(function (id) { var el = $(id); if (el) { el.hidden = false; (el.tagName === 'A' ? el : el.querySelector('a')).href = linkPlanoB(); } });
  }
  function esconderPlanoB() { $('planB').hidden = true; $('ctaPlanB').hidden = true; }
  document.addEventListener('click', function (e) {   // atualiza a mensagem com o que o cliente escolheu
    var a = e.target.closest('#planB a, #ctaPlanB'); if (a) a.href = linkPlanoB();
  }, true);

  function carregarAgenda() {
    var lento = setTimeout(function () { if (!dados) mostrarPlanoB(); }, LENTO_MS);
    return apiGet({ acao: 'agenda' }).then(function (d) {
      clearTimeout(lento);
      if (!d.ok) throw new Error(d.erro || 'erro');
      relogio = d.agora - Date.now();
      if (!dados) esconderPlanoB();   // só some o aviso de "carregando devagar"; o de reserva com erro continua
      dados = d; numeroBarbeiro();
      if (!sel.dia) sel.dia = d.dias[0].dia;
      $('loading').hidden = true; $('content').hidden = false;
      // Se o horário escolhido foi ocupado enquanto o cliente pensava, desmarca
      if (sel.horario && estadoHorario(sel.dia, sel.horario) !== 'livre') { sel.horario = null; toast('O horário que você escolheu acabou de ser ocupado. Escolhe outro.'); }
      renderTudo();
      if (reserva && reserva.sincronizar) enviarJaPaguei(); // "Já paguei" que não chegou (internet caiu)
    }).catch(function () {
      clearTimeout(lento);
      if (!dados) { $('loading').innerHTML = 'Não deu pra carregar os horários. Confere a internet e <button class="linkbtn" type="button" onclick="location.reload()">tenta de novo</button>.'; mostrarPlanoB(); }
    });
  }

  // ---------- Agenda ----------
  function estadoHorario(dia, h) {
    var r = reservaAtiva();
    if (r && r.dia === dia && r.horario === h) return 'meu';
    var d = diaDados(dia);
    if ((d.passados || []).indexOf(h) >= 0) return 'passado';
    if (d.ocupados.indexOf(h) >= 0) return 'ocupado';
    if (d.reservando.indexOf(h) >= 0) return semResposta === dia + ' ' + h ? 'livre' : 'reservando';  // deixa tentar de novo
    return 'livre';
  }
  function livres(dia) { return dados.horarios.filter(function (h) { return estadoHorario(dia, h) === 'livre'; }).length; }

  function renderDias() {
    $('days').innerHTML = dados.dias.map(function (d) {
      var i = infoDia(d.dia), f = livres(d.dia);
      return '<button type="button" class="day" data-dia="' + d.dia + '" aria-pressed="' + (sel.dia === d.dia) + '"><span class="wd">' + i.curto + '</span><span class="num">' + i.num + '</span><span class="mo">dez</span>' +
        '<span class="free' + (f <= 4 ? ' low' : '') + '">' + (f === 0 ? 'lotado' : f + ' livres') + '</span></button>';
    }).join('');
  }
  $('days').addEventListener('click', function (e) {
    var b = e.target.closest('.day'); if (!b) return;
    sel.dia = b.dataset.dia; sel.horario = null; renderTudo();
  });

  function renderServicos() {
    var h = '', grupo = '';
    dados.servicos.forEach(function (s) {
      if (s.grupo !== grupo) { grupo = s.grupo; h += '<div class="sgroup">' + esc(grupo) + '<span>sinal ' + brl(s.sinal).replace(',00', '') + '</span></div>'; }
      var nota = s.preco <= s.sinal ? 'paga tudo no Pix' : (s.desc || '');
      h += '<button type="button" class="svc" data-svc="' + esc(s.id) + '" aria-pressed="' + (sel.servico === s.id) + '"><span class="radio"></span><span><b>' + esc(s.nome) + '</b>' + (nota ? '<small>' + esc(nota) + '</small>' : '') + '</span><span class="price">R$ ' + s.preco + '</span></button>';
    });
    $('services').innerHTML = h;
  }
  $('services').addEventListener('click', function (e) {
    var b = e.target.closest('.svc'); if (!b) return;
    sel.servico = b.dataset.svc; renderServicos(); renderCta();
  });

  // Manhã 06:30-12:30 · Tarde 13:00-18:00 · Noite 18:30-23:30 (igual na página do barbeiro)
  var PERIODOS = [['Manhã', 0, 780], ['Tarde', 780, 1110], ['Noite', 1110, 1440]];
  function renderHorarios() {
    var h = '';
    PERIODOS.forEach(function (p) {
      var lista = dados.horarios.filter(function (x) { var m = minutos(x); return m >= p[1] && m < p[2]; });
      if (!lista.length) return;
      h += '<div class="period">' + p[0] + '</div><div class="slots">';
      lista.forEach(function (x) {
        var st = estadoHorario(sel.dia, x), cls = 'slot', tag = '', dis = '';
        if (st === 'ocupado' || st === 'passado') { cls += ' busy'; dis = ' aria-disabled="true"'; }
        else if (st === 'reservando') { cls += ' pend'; tag = '<span class="tag">reservando</span>'; dis = ' aria-disabled="true"'; }
        else if (st === 'meu') { cls += ' mine'; tag = '<span class="tag">seu</span>'; }
        h += '<button type="button" class="' + cls + '" data-h="' + x + '"' + dis + ' aria-pressed="' + (sel.horario === x) + '">' + x + tag + '</button>';
      });
      h += '</div>';
    });
    $('slots').innerHTML = h;
  }
  $('slots').addEventListener('click', function (e) {
    var b = e.target.closest('.slot'); if (!b) return;
    var h = b.dataset.h, st = estadoHorario(sel.dia, h);
    if (st === 'meu') { abrirTicket(); return; }
    if (st !== 'livre') {
      toast(st === 'reservando' ? 'Alguém está pagando o sinal desse horário. Tenta outro.' : st === 'passado' ? 'Esse horário já passou.' : 'Esse horário já está ocupado.');
      b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); return;
    }
    if (reservaAtiva()) { toast('Você já tem um horário. Cancela ele antes de pegar outro.'); return; }
    sel.horario = sel.horario === h ? null : h; renderHorarios(); renderCta();
  });

  // ---------- Nome e WhatsApp ----------
  var nome = $('nome'), whats = $('whats');
  try { var salvo = JSON.parse(localStorage.getItem(KEY + '-dados')) || {}; nome.value = salvo.nome || ''; whats.value = salvo.whats || ''; } catch (e) { }
  function lembrarDados() { try { localStorage.setItem(KEY + '-dados', JSON.stringify({ nome: nome.value, whats: whats.value })); } catch (e) { } }
  function digitos(s) { return String(s).replace(/\D/g, ''); }
  function whatsValido() { var d = digitos(whats.value); return d.length === 10 || d.length === 11 || /^55\d{10,11}$/.test(d); }
  whats.addEventListener('input', function () {
    // máscara simples: (85) 99999-9999
    var d = digitos(whats.value).slice(0, 11), m = d;
    if (d.length > 2) m = '(' + d.slice(0, 2) + ') ' + d.slice(2);
    if (d.length > 7) m = '(' + d.slice(0, 2) + ') ' + d.slice(2, d.length - 4) + '-' + d.slice(-4);
    whats.value = m; whats.classList.remove('bad'); lembrarDados(); renderCta();
  });
  nome.addEventListener('input', function () { lembrarDados(); renderCta(); });

  // ---------- Barra de baixo ----------
  function renderCta() {
    var mostra = !!(dados && sel.horario); $('cta').classList.toggle('show', mostra); if (!mostra) return;
    var i = infoDia(sel.dia), s = servicoPorId(sel.servico);
    $('sumL').textContent = i.curto + ', ' + i.num + ' dez · ' + sel.horario + ' · ' + s.nome;
    $('sumR').textContent = (s.preco <= s.sinal ? 'Pix ' : 'Sinal ') + brl(Math.min(s.sinal, s.preco));
    var falta = nome.value.trim().length < 2 ? 'Digite seu nome pra continuar' : !whatsValido() ? 'Digite seu WhatsApp com DDD' : '';
    $('reserve').disabled = !!falta; $('reserve').textContent = falta || 'Reservar e pagar sinal';
  }
  $('reserve').addEventListener('click', function () {
    var btn = this; if (btn.disabled) return;
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Segurando seu horário…';
    var tentativa = sel.dia + ' ' + sel.horario;
    apiPost({ acao: 'reservar', dia: sel.dia, horario: sel.horario, servico: sel.servico, nome: nome.value.trim(), whatsapp: whats.value })
      .then(function (r) {
        semResposta = null;
        if (!r.ok) {
          toast(r.msg || 'Não deu pra reservar. Tenta de novo.');
          if (r.erro === 'servidor_ocupado' || r.erro === 'interno') mostrarPlanoB();
          if (r.erro === 'horario_ocupado' || r.erro === 'horario_passado') sel.horario = null;
          renderCta(); carregarAgenda(); return;
        }
        esconderPlanoB();
        reserva = r.reserva; reserva.status = normStatus(reserva.status); reserva.whatsappBarbeiro = r.whatsapp; reserva.instagram = dados.instagram;
        salvarReserva(); sel.horario = null; renderTudo(); abrirTicket();
        carregarAgenda();
      })
      .catch(function () { semResposta = tentativa; toast('O servidor não respondeu. Tenta de novo ou agenda pelo WhatsApp.'); mostrarPlanoB(); renderCta(); });
  });

  // ---------- Pix: QR Code ----------
  function desenharQR(texto) {
    var el = $('qr');
    if (!texto) { el.innerHTML = '<p style="padding:1rem;max-width:22ch;text-align:center">Pix ainda não configurado. Fala com o barbeiro no WhatsApp.</p>'; return; }
    if (typeof qrcode !== 'function') { el.innerHTML = '<p style="padding:1rem">Use o "copia e cola" abaixo.</p>'; return; }
    var q = qrcode(0, 'M'); q.addData(texto); q.make();
    var n = q.getModuleCount(), pad = 2, d = '';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + (c + pad) + ' ' + (r + pad) + 'h1v1h-1z';
    el.innerHTML = '<svg viewBox="0 0 ' + (n + pad * 2) + ' ' + (n + pad * 2) + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="' + d + '" fill="#111"/></svg>';
  }

  // ---------- Tela do ticket ----------
  var CIRC = 2 * Math.PI * 44; $('ringFg').style.strokeDasharray = CIRC;
  var timer = null, timerStatus = null;

  function linkWhats() {
    var b = reserva, i = infoDia(b.dia);
    var valores = b.falta > 0
      ? 'Total ' + brl(b.total) + ' | Sinal pago ' + brl(b.sinal) + ' | Falta ' + brl(b.falta)
      : 'Paguei tudo no Pix: ' + brl(b.total);
    var msg = 'Olá! Fiz meu agendamento na Nobre Barber ✂️\n' +
      'Nome: ' + b.nome + '\n' +
      'Dia: ' + i.num + '/12 (' + i.longo + ') às ' + b.horario + ' | Serviço: ' + b.servico + '\n' +
      valores + '\n' +
      'Código: ' + b.id + '\n' +
      'Segue o comprovante do Pix 👇';
    return 'https://wa.me/' + ((dados && dados.whatsapp) || b.whatsappBarbeiro || '') + '?text=' + encodeURIComponent(msg);
  }

  // Mensagem pronta pra pedir cancelamento ao barbeiro (depois do "Já paguei" o sinal está com ele)
  function linkCancelarWhats() {
    var b = reserva, i = infoDia(b.dia);
    var msg = 'Olá! Preciso CANCELAR meu horário na Nobre Barber.\n' +
      'Nome: ' + b.nome + '\n' +
      'Dia: ' + i.num + '/12 (' + i.longo + ') às ' + b.horario + ' | Serviço: ' + b.servico + '\n' +
      'Código: ' + b.id;
    return 'https://wa.me/' + ((dados && dados.whatsapp) || b.whatsappBarbeiro || '') + '?text=' + encodeURIComponent(msg);
  }
  function blocoCancelarPago() {
    return '<div class="cancel-box"><b>Precisa cancelar?</b>' +
      '<p>Como você já pagou o sinal, o cancelamento é feito com o barbeiro pelo WhatsApp. Avise o quanto antes: assim ele libera o horário e combina com você o que fazer com o sinal.</p>' +
      '<a class="btn danger" href="' + linkCancelarWhats() + '" target="_blank" rel="noopener">Pedir cancelamento no WhatsApp</a></div>';
  }

  function abrirTicket() {
    if (!reserva) return;
    $('view-agenda').hidden = true; $('view-pix').hidden = false; window.scrollTo(0, 0);
    var b = reserva, i = infoDia(b.dia);
    $('info').innerHTML =
      '<dt>Nome</dt><dd>' + esc(b.nome) + '</dd>' +
      '<dt>Dia</dt><dd>' + i.longo + ', ' + i.num + ' de ' + i.mes + '</dd>' +
      '<dt>Horário</dt><dd>' + b.horario + ' às ' + horaFim(b.horario) + '</dd>' +
      '<dt>Serviço</dt><dd>' + esc(b.servico) + '</dd>' +
      '<dt>Código</dt><dd class="code-id">' + esc(b.id) + '</dd>';
    $('money').innerHTML = '<div><span>Serviço</span><span>' + brl(b.total) + '</span></div>' + (b.falta <= 0
      ? '<div class="now"><span>Pix agora (valor total)</span><span>' + brl(b.sinal) + '</span></div><div class="rest"><span>Na hora você não paga nada</span><span>' + brl(0) + '</span></div>'
      : '<div class="now"><span>Sinal agora</span><span>' + brl(b.sinal) + '</span></div><div class="rest"><span>Falta pagar na hora</span><span>' + brl(b.falta) + '</span></div>');
    $('pixCode').textContent = b.pix || '';
    $('copyBtn').hidden = !b.pix;
    desenharQR(b.pix);
    $('paidBtn').href = linkWhats();
    renderEstado();
    clearInterval(timer); timer = setInterval(tick, 1000); tick();
    clearInterval(timerStatus); timerStatus = setInterval(conferirStatus, ATUALIZA_STATUS_MS);
  }

  var BTN_WA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3z"/></svg>';  // ícone do WhatsApp
  function botaoInsta() {
    var ig = reserva.instagram || 'nobrebarber_ofc';
    return '<a class="btn ig" href="https://instagram.com/' + encodeURIComponent(ig) + '" target="_blank" rel="noopener">Seguir @' + esc(ig) + ' no Instagram</a>';
  }

  // ---------- "Me lembrar": põe o horário na agenda do celular ----------
  var LEMBRETE_MIN = 30;               // duração do evento na agenda do cliente
  var ENDERECO = 'R. Peru, 1706, Parangaba, Fortaleza';
  // iPad novo se apresenta como Mac; a diferença é que ele tem tela de toque
  var EH_APPLE = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  var NAVEGADOR_INTERNO = /Instagram|FBAN|FBAV/i.test(navigator.userAgent);  // abriu dentro do Instagram/Facebook

  function eventoAgenda() {
    var b = reserva, p = b.dia.split('/'), ini = minutos(b.horario);
    function quando(m) { return ANO + p[1] + p[0] + 'T' + String(Math.floor(m / 60)).padStart(2, '0') + String(m % 60).padStart(2, '0') + '00'; }
    return {
      titulo: 'Nobre Barber - ' + b.servico, inicio: quando(ini), fim: quando(ini + LEMBRETE_MIN),
      descricao: (b.falta > 0 ? 'Falta pagar na hora: ' + brl(b.falta) + '. ' : '') + 'Código: ' + b.id,
    };
  }
  function linkGoogleAgenda() {
    var e = eventoAgenda();
    return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(e.titulo) +
      '&dates=' + e.inicio + '/' + e.fim + '&ctz=America/Fortaleza&details=' + encodeURIComponent(e.descricao) + '&location=' + encodeURIComponent(ENDERECO);
  }
  function textoIcs() {
    var e = eventoAgenda();
    function t(s) { return s.replace(/([\;,])/g, '\\$1'); }   // vírgula e ponto e vírgula precisam de barra no .ics
    function alarme(antes) { return ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + t(e.titulo), 'TRIGGER:' + antes, 'END:VALARM']; }
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nobre Barber//Agenda//PT', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VTIMEZONE', 'TZID:America/Fortaleza', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:-0300', 'TZOFFSETTO:-0300', 'TZNAME:-03', 'END:STANDARD', 'END:VTIMEZONE',
      'BEGIN:VEVENT', 'UID:' + reserva.id + '@nobrebarber', 'DTSTAMP:' + new Date().toISOString().replace(/[-:]|\.\d+/g, ''),
      'DTSTART;TZID=America/Fortaleza:' + e.inicio, 'DTEND;TZID=America/Fortaleza:' + e.fim,
      'SUMMARY:' + t(e.titulo), 'DESCRIPTION:' + t(e.descricao), 'LOCATION:' + t(ENDERECO)]
      .concat(alarme('-P1D'), alarme('-PT1H'), ['END:VEVENT', 'END:VCALENDAR', '']).join('\r\n');
  }
  function baixarIcs() {
    var url = URL.createObjectURL(new Blob([textoIcs()], { type: 'text/calendar;charset=utf-8' }));
    var a = document.createElement('a'); a.href = url; a.download = 'nobre-barber.ics';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    toast('Abra o arquivo baixado e toque em Adicionar.');
  }
  function blocoLembrar() {
    function opcao(ics, classe, texto) {
      return ics ? '<button class="' + classe + '" type="button" data-act="ics">' + texto + '</button>'
        : '<a class="' + classe + '" href="' + esc(linkGoogleAgenda()) + '" target="_blank" rel="noopener">' + texto + '</a>';
    }
    return '<div style="text-align:center">' + opcao(EH_APPLE, 'btn gold', 'Me lembrar') +
      '<div style="margin-top:.5rem">' + opcao(!EH_APPLE, 'linkbtn', 'usar a outra opção') + '</div>' +
      (NAVEGADOR_INTERNO ? '<small style="color:var(--muted)">Se a agenda não abrir, tire um print desta tela pra não esquecer.</small>' : '') + '</div>';
  }

  function renderEstado() {
    var b = reserva, st = b.status, area = $('stateArea'), i = infoDia(b.dia);
    var pagando = st === 'PENDENTE';
    $('payArea').hidden = !pagando; area.hidden = pagando; $('tTop').hidden = !pagando; document.querySelector('.perf').hidden = !pagando;
    if (pagando) return;

    if (st === 'PAGO') {
      area.innerHTML = '<div class="state ok"><div class="ic">✓</div><h3>Horário garantido</h3><p>Te esperamos ' + i.longo + ', dia ' + i.num + ' de ' + i.mes + ', às ' + b.horario + '. Chega uns 5 minutinhos antes.' + (b.falta > 0 ? ' Na hora, falta pagar ' + brl(b.falta) + '.' : '') + '</p></div>' +
        '<div class="warn"><p><b>Ainda não mandou o comprovante?</b> Toca no botão abaixo pra enviar no WhatsApp. O barbeiro confere o Pix no banco.</p></div>' +
        '<div class="actions"><a class="btn wa" href="' + linkWhats() + '" target="_blank" rel="noopener">' + BTN_WA + 'Reenviar comprovante no WhatsApp</a>' + blocoLembrar() + botaoInsta() +
        '<button class="btn ghost" type="button" data-act="agenda">Voltar pra agenda</button></div>' + blocoCancelarPago();
    } else if (st === 'EXPIRADO') {
      area.innerHTML = '<div class="state exp"><div class="ic">!</div><h3>Tempo esgotado</h3><p>Ninguém tocou em "Já paguei" a tempo, então o horário das ' + b.horario + ' voltou pra agenda.</p></div>' +
        '<div class="actions"><button class="btn gold" type="button" data-act="novo">Escolher outro horário</button>' +
        '<button class="linkbtn" type="button" data-act="pagueiAtrasado">Eu já paguei! Guardar meu horário</button></div>';
    } else { // CANCELADO
      area.innerHTML = '<div class="state exp"><div class="ic">×</div><h3>Reserva cancelada</h3><p>Esse horário não está mais reservado pra você.</p></div>' +
        '<div class="actions"><button class="btn gold" type="button" data-act="novo">Escolher outro horário</button></div>';
    }
  }

  $('stateArea').addEventListener('click', function (e) {
    var a = e.target.closest('[data-act]'); if (!a) return;
    if (a.dataset.act === 'novo') { reserva = null; salvarReserva(); irParaAgenda(); }
    else if (a.dataset.act === 'agenda') irParaAgenda();
    else if (a.dataset.act === 'ics') baixarIcs();
    else if (a.dataset.act === 'pagueiAtrasado') {
      // Pagou mas o tempo passou: o servidor aceita se ninguém pegou o horário.
      a.textContent = 'Conferindo…';
      apiPost({ acao: 'comprovante', id: reserva.id }).then(function (r) {
        // Sem window.open aqui: depois de esperar a internet, o celular bloqueia a janela.
        // A tela nova já tem o botão verde "Reenviar comprovante no WhatsApp".
        if (r.ok) { reserva.status = 'PAGO'; reserva.sincronizar = false; salvarReserva(); renderEstado(); renderAviso(); toast('Horário guardado! Agora manda o comprovante no WhatsApp.'); }
        else { toast(r.msg || 'Outra pessoa já pegou esse horário.'); a.outerHTML = '<a class="btn wa" href="' + linkWhats() + '" target="_blank" rel="noopener">' + BTN_WA + 'Falar com o barbeiro no WhatsApp</a>'; }
      }).catch(function () { a.textContent = 'Sem conexão. Toque de novo'; });
    }
  });

  function tick() {
    var b = reserva; if (!b || b.status !== 'PENDENTE') return;
    var total = (dados ? dados.minutosExpiracao : 20) * 60000;
    var resta = Math.max(0, b.expiraEm - agora());
    var mm = Math.floor(resta / 60000), ss = Math.floor(resta / 1000) % 60;
    $('tm').textContent = String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
    $('alertTime').textContent = resta >= 60000 ? Math.ceil(resta / 60000) + ' min' : ss + ' s';
    $('ringFg').style.strokeDashoffset = CIRC * (1 - resta / total);
    $('ring').classList.toggle('urgent', resta < 60000);
    if (resta <= 0) { b.status = 'EXPIRADO'; salvarReserva(); renderEstado(); renderAviso(); toast('O horário das ' + b.horario + ' voltou pra agenda.'); }
  }

  // Aplica o status que veio do servidor. Se o cliente tocou em "Já paguei" mas o aviso
  // não chegou no servidor (internet caiu), manda de novo em vez de voltar pra tela do Pix.
  function aplicarStatus(st) {
    st = normStatus(st);
    if (reserva.sincronizar && reserva.status === 'PAGO' && (st === 'PENDENTE' || st === 'EXPIRADO')) {
      enviarJaPaguei(); return;
    }
    if (st === reserva.status) return;
    reserva.status = st; salvarReserva();
    if (!$('view-pix').hidden) renderEstado();
    renderAviso();
  }

  function conferirStatus() {
    if (!reserva || ['PENDENTE', 'PAGO'].indexOf(reserva.status) < 0) return;
    apiGet({ acao: 'status', id: reserva.id }).then(function (r) { if (r.ok) aplicarStatus(r.status); }).catch(function () { });
  }

  // Conta pro servidor que o cliente pagou. "sincronizar" fica true até o servidor responder.
  function enviarJaPaguei() {
    if (!reserva) return;
    reserva.sincronizar = true; salvarReserva();
    var id = reserva.id;
    return apiPost({ acao: 'comprovante', id: id }, true).then(function (r) {
      if (!reserva || reserva.id !== id) return;
      if (r.ok) { reserva.sincronizar = false; reserva.status = normStatus(r.status) || 'PAGO'; salvarReserva(); return; }
      if (r.erro === 'servidor_ocupado' || r.erro === 'interno') { setTimeout(enviarJaPaguei, 5000); return; } // tenta de novo
      reserva.sincronizar = false; reserva.status = normStatus(r.status) || 'EXPIRADO'; salvarReserva();
      if (!$('view-pix').hidden) renderEstado(); renderAviso();
      toast(r.msg || 'Não deu pra guardar o horário.');
    }).catch(function () { /* sem internet: fica marcado e o conferirStatus tenta de novo */ });
  }

  // "Já paguei": guarda a vaga NA HORA e abre o WhatsApp (o link abre sozinho, é um <a>).
  $('paidBtn').addEventListener('click', function () {
    if (!reserva || reserva.status !== 'PENDENTE') return;
    reserva.status = 'PAGO'; salvarReserva();
    if (!reserva.whatsappBarbeiro) toast('Pagamento registrado. O WhatsApp do barbeiro ainda não foi configurado.');
    enviarJaPaguei();
    setTimeout(function () { renderEstado(); renderAviso(); }, 300);
  });

  $('copyBtn').addEventListener('click', function () {
    var btn = this, code = reserva.pix;
    function ok() { btn.textContent = 'Copiado!'; btn.classList.add('done'); setTimeout(function () { btn.textContent = 'Copiar'; btn.classList.remove('done'); }, 1800); }
    function plano() { var r = document.createRange(); r.selectNodeContents($('pixCode')); var s = getSelection(); s.removeAllRanges(); s.addRange(r); try { document.execCommand('copy'); ok(); } catch (e) { btn.textContent = 'Segure e copie'; } }
    try { navigator.clipboard.writeText(code).then(ok, plano); } catch (e) { plano(); }
  });

  var cancelArmado = false, cancelTimer = null, cancelando = false;
  $('cancelBtn').addEventListener('click', function () {
    var btn = this;
    if (cancelando || !reserva) return;
    if (!cancelArmado) {
      cancelArmado = true; btn.textContent = 'Tem certeza? Toque de novo pra cancelar';
      cancelTimer = setTimeout(function () { cancelArmado = false; btn.textContent = 'Cancelar reserva'; }, 4000);
      return;
    }
    clearTimeout(cancelTimer); cancelArmado = false; cancelando = true; btn.disabled = true; btn.textContent = 'Cancelando…';
    function fim() { cancelando = false; btn.disabled = false; btn.textContent = 'Cancelar reserva'; }
    apiPost({ acao: 'cancelar', id: reserva.id }).then(function (r) {
      fim();
      if (r.ok || r.erro === 'nao_encontrada' || r.status === 'CANCELADO') {
        reserva = null; salvarReserva(); toast('Reserva cancelada. O horário voltou pra agenda.'); irParaAgenda(); return;
      }
      if (r.status) { reserva.status = normStatus(r.status); salvarReserva(); renderEstado(); renderAviso(); }
      toast(r.msg || 'Não deu pra cancelar agora. Tenta de novo.');   // ex.: servidor ocupado: a reserva continua
    }).catch(function () { fim(); toast('Sem conexão. Tenta de novo.'); });
  });

  $('back').addEventListener('click', irParaAgenda);
  function irParaAgenda() {
    clearInterval(timer); clearInterval(timerStatus);
    $('view-pix').hidden = true; $('view-agenda').hidden = false; window.scrollTo(0, 0);
    renderTudo(); carregarAgenda();
  }

  // ---------- Aviso "você tem um horário" no topo ----------
  function renderAviso() {
    var b = reservaAtiva(); $('activeBar').hidden = !b; if (!b) return;
    var i = infoDia(b.dia);
    $('activeTxt').textContent = b.status === 'PAGO' ? 'Seu horário está garantido' : 'Você tem um horário segurado (falta o Pix)';
    $('activeSub').textContent = i.curto + ', ' + i.num + ' dez às ' + b.horario + (b.status === 'PAGO' ? ' · toque em "Ver" pra abrir o ticket' : ' · toque em "Ver" pra pagar ou cancelar');
  }
  $('activeGo').addEventListener('click', abrirTicket);

  function renderTudo() {
    renderAviso();
    if (!dados) return;
    renderDias(); renderServicos(); renderHorarios(); renderCta();
    var d = duracao(); if ($('duracao')) $('duracao').textContent = d + ' min cada';
  }

  // ---------- Começo ----------
  if (!API_URL || API_URL === 'PREENCHER') {
    $('setupNotice').hidden = false;
    $('loading').innerHTML = 'Configure a API_URL no config.js.';
    return;
  }
  // Pendente vencida no celular vira expirada (o servidor confirma depois)
  if (reserva && reserva.status === 'PENDENTE' && reserva.expiraEm < Date.now()) { reserva.status = 'EXPIRADO'; salvarReserva(); }
  renderAviso();
  carregarAgenda().then(function () {
    // Cliente reabriu o link com uma reserva: confere o status e mostra o ticket
    if (reserva) {
      apiGet({ acao: 'status', id: reserva.id }).then(function (r) {
        if (r.ok) aplicarStatus(r.status);
        else if (r.erro === 'nao_encontrada') { reserva = null; salvarReserva(); }
        renderTudo();
        if (reservaAtiva() || (reserva && reserva.status === 'EXPIRADO')) abrirTicket();
      }).catch(function () { if (reservaAtiva()) abrirTicket(); });
    }
  });
  setInterval(function () { if (!$('view-agenda').hidden && !document.hidden) carregarAgenda(); }, ATUALIZA_AGENDA_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { if (!$('view-agenda').hidden) carregarAgenda(); else conferirStatus(); } });
})();
