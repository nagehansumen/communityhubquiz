#!/usr/bin/env ruby
# encoding: utf-8
# frozen_string_literal: true

# Community Hub Quiz Night - Sıfır bağımlılıklı yerel macOS Ruby sunucusu
# Çalıştırma: ruby local-server.rb
# (Node.js olmadan doğrudan macOS üzerinde gerçek zamanlı test için)

require 'socket'
require 'json'
require 'uri'
require 'fileutils'
require 'securerandom'
require 'thread'

PORT = (ENV['PORT'] || 3000).to_i
HOST = ENV['HOST'] || '0.0.0.0'
ADMIN_PIN = (ENV['ADMIN_PIN'] || 'hub2026').strip
MIN_RETENTION_HOURS = 5
MAX_RETENTION_HOURS = 8
DEFAULT_RETENTION_HOURS = [[(ENV['RETENTION_HOURS'] || 6).to_i, MIN_RETENTION_HOURS].max, MAX_RETENTION_HOURS].min
DEFAULT_TABLE_COUNT = [[(ENV['TABLE_COUNT'] || 30).to_i, 1].max, 100].min

BASE_DIR = File.expand_path(__dir__)
PUBLIC_DIR = File.join(BASE_DIR, 'public')
DATA_DIR = ENV['DATA_DIR'] || File.join(BASE_DIR, 'data')
DATA_FILE = File.join(DATA_DIR, 'session.json')

MIME_TYPES = {
  '.html' => 'text/html; charset=utf-8',
  '.css' => 'text/css; charset=utf-8',
  '.js' => 'application/javascript; charset=utf-8',
  '.json' => 'application/json; charset=utf-8',
  '.svg' => 'image/svg+xml',
  '.png' => 'image/png',
  '.ico' => 'image/x-icon',
  '.webmanifest' => 'application/manifest+json; charset=utf-8'
}.freeze

def now_ms
  (Time.now.to_f * 1000).to_i
end

def clamp_int(val, min, max)
  v = val.to_i
  return min if v < min
  return max if v > max
  v
end

def sanitize_text(input, max_len = 280)
  input.to_s.gsub("\r\n", "\n").gsub(/\s+/, ' ').strip[0, max_len] || ''
end

class QuizStore
  attr_reader :session

  def initialize(data_file = DATA_FILE)
    @data_file = data_file
    @mutex = Mutex.new
    @sse_clients = []
    @session = load_or_create
  end

  def create_fresh_session(retention_hours = DEFAULT_RETENTION_HOURS, table_count = DEFAULT_TABLE_COUNT)
    t = now_ms
    hours = clamp_int(retention_hours, MIN_RETENTION_HOURS, MAX_RETENTION_HOURS)
    ymd = Time.now.strftime('%Y%m%d')
    {
      'sessionId' => "ch-#{ymd}-#{SecureRandom.hex(3)}",
      'venueName' => 'Community Hub',
      'tableCount' => clamp_int(table_count, 1, 100),
      'createdAt' => t,
      'retentionHours' => hours,
      'expiresAt' => t + hours * 3_600_000,
      'version' => 1,
      'currentQuestion' => 1,
      'questionOpen' => true,
      'questions' => {
        '1' => {
          'number' => 1,
          'label' => '',
          'answerKey' => '',
          'points' => 1,
          'openedAt' => t,
          'lockedAt' => nil
        }
      },
      'tables' => {},
      'answers' => {}
    }
  end

  def load_or_create
    FileUtils.mkdir_p(File.dirname(@data_file))
    if File.exist?(@data_file)
      begin
        parsed = JSON.parse(File.read(@data_file, encoding: 'UTF-8'))
        return parsed if parsed.is_a?(Hash) && parsed['expiresAt'].to_i > now_ms

        File.delete(@data_file) if File.exist?(@data_file)
      rescue StandardError
        # fallback to fresh
      end
    end
    fresh = create_fresh_session
    persist(fresh)
    fresh
  end

  def persist(data = @session)
    FileUtils.mkdir_p(File.dirname(@data_file))
    tmp = "#{@data_file}.tmp"
    File.write(tmp, JSON.pretty_generate(data), encoding: 'UTF-8')
    File.rename(tmp, @data_file)
  end

  def synchronize(&block)
    @mutex.synchronize do
      purge_expired_locked!
      block.call
    end
  end

  def purge_expired_locked!
    return false unless now_ms >= @session['expiresAt'].to_i

    File.delete(@data_file) if File.exist?(@data_file)
    @session = create_fresh_session(@session['retentionHours'], @session['tableCount'])
    persist
    broadcast_locked('session_expired')
    true
  end

  def ensure_question_locked(num)
    key = num.to_s
    @session['questions'][key] ||= {
      'number' => num,
      'label' => '',
      'answerKey' => '',
      'points' => 1,
      'openedAt' => now_ms,
      'lockedAt' => nil
    }
  end

  def add_sse_client(socket)
    @mutex.synchronize { @sse_clients << socket }
  end

  def remove_sse_client(socket)
    @mutex.synchronize { @sse_clients.delete(socket) }
  end

  def broadcast_locked(reason = 'update')
    @session['version'] = @session['version'].to_i + 1
    payload = JSON.generate({
      type: reason,
      version: @session['version'],
      sessionId: @session['sessionId'],
      currentQuestion: @session['currentQuestion'],
      questionOpen: @session['questionOpen'],
      expiresAt: @session['expiresAt']
    })
    msg = "event: update\ndata: #{payload}\n\n"
    dead = []
    @sse_clients.each do |sock|
      begin
        sock.write(msg)
      rescue StandardError
        dead << sock
      end
    end
    dead.each { |s| @sse_clients.delete(s) }
  end

  def ping_sse_clients
    dead = []
    @mutex.synchronize do
      purge_expired_locked!
      @sse_clients.each do |sock|
        begin
          sock.write(": ping\n\n")
        rescue StandardError
          dead << sock
        end
      end
      dead.each { |s| @sse_clients.delete(s) }
    end
  end

  def guest_state(table_num)
    synchronize do
      q_key = @session['currentQuestion'].to_s
      active_q = @session['questions'][q_key] || { 'number' => @session['currentQuestion'], 'label' => '', 'points' => 1 }

      tables_summary = {}
      @session['tables'].each do |k, t|
        tables_summary[k] = { 'number' => t['number'], 'teamName' => t['teamName'] }
      end

      my_answers = {}
      if table_num >= 1 && table_num <= @session['tableCount'].to_i
        @session['answers'].each_value do |ans|
          next unless ans['tableNumber'].to_i == table_num

          my_answers[ans['questionNumber'].to_s] = {
            'questionNumber' => ans['questionNumber'],
            'text' => ans['text'],
            'submittedAt' => ans['submittedAt'],
            'updatedAt' => ans['updatedAt'],
            'status' => ans['status'],
            'points' => ans['points']
          }
        end
      end

      {
        'sessionId' => @session['sessionId'],
        'venueName' => @session['venueName'],
        'tableCount' => @session['tableCount'],
        'retentionHours' => @session['retentionHours'],
        'createdAt' => @session['createdAt'],
        'expiresAt' => @session['expiresAt'],
        'version' => @session['version'],
        'currentQuestion' => @session['currentQuestion'],
        'questionOpen' => @session['questionOpen'],
        'activeQuestion' => {
          'number' => active_q['number'],
          'label' => active_q['label'] || '',
          'points' => active_q['points'] || 1,
          'openedAt' => active_q['openedAt'],
          'lockedAt' => active_q['lockedAt']
        },
        'tables' => tables_summary,
        'myAnswers' => my_answers,
        'serverNow' => now_ms
      }
    end
  end

  def admin_state
    synchronize do
      @session.merge('serverNow' => now_ms)
    end
  end
end

def write_http_response(socket, status_code, status_text, headers, body = '')
  body_bytes = body.to_s.b
  hdrs = {
    'Content-Length' => body_bytes.bytesize.to_s,
    'Connection' => 'close'
  }.merge(headers)
  head = +"HTTP/1.1 #{status_code} #{status_text}\r\n"
  hdrs.each { |k, v| head << "#{k}: #{v}\r\n" }
  head << "\r\n"
  socket.write(head)
  socket.write(body_bytes) unless body_bytes.empty?
end

def write_json(socket, status_code, data)
  status_map = { 200 => 'OK', 400 => 'Bad Request', 401 => 'Unauthorized', 404 => 'Not Found', 409 => 'Conflict' }
  write_http_response(
    socket,
    status_code,
    status_map[status_code] || 'OK',
    { 'Content-Type' => 'application/json; charset=utf-8', 'Cache-Control' => 'no-store' },
    JSON.generate(data)
  )
end

def parse_query(query_string)
  return {} if query_string.nil? || query_string.empty?

  URI.decode_www_form(query_string).to_h
rescue StandardError
  {}
end

def handle_request(store, socket)
  request_line = socket.gets
  return unless request_line

  method, raw_target, = request_line.strip.split(' ', 3)
  return unless method && raw_target

  headers = {}
  while (line = socket.gets)
    break if line == "\r\n" || line == "\n"

    k, v = line.split(':', 2)
    headers[k.downcase.strip] = v.strip if k && v
  end

  content_length = headers['content-length'].to_i
  raw_body = content_length.positive? ? socket.read(content_length) : ''
  body = raw_body && !raw_body.empty? ? JSON.parse(raw_body) : {}

  uri = URI.parse("http://localhost#{raw_target}")
  pathname = uri.path
  query = parse_query(uri.query)

  # SSE stream
  if method == 'GET' && pathname == '/api/events'
    init_data = store.synchronize do
      JSON.generate({ sessionId: store.session['sessionId'], version: store.session['version'] })
    end
    socket.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n")
    socket.write("event: connected\ndata: #{init_data}\n\n")
    store.add_sse_client(socket)
    # Keep thread blocked until client disconnects
    begin
      socket.read(1)
    rescue StandardError
      # disconnected
    ensure
      store.remove_sse_client(socket)
    end
    return
  end

  if method == 'GET' && pathname == '/api/health'
    s = store.admin_state
    return write_json(socket, 200, { ok: true, sessionId: s['sessionId'], retentionHours: s['retentionHours'], expiresAt: s['expiresAt'] })
  end

  if method == 'GET' && pathname == '/api/state'
    return write_json(socket, 200, store.guest_state(query['table'].to_i))
  end

  if method == 'POST' && pathname == '/api/table/join'
    table_num = body['tableNumber'].to_i
    team_name = sanitize_text(body['teamName'], 48)
    result = store.synchronize do
      max_tables = store.session['tableCount'].to_i
      return write_json(socket, 400, { error: "Geçerli bir masa numarası seçin (1-#{max_tables})." }) if table_num < 1 || table_num > max_tables
      return write_json(socket, 400, { error: 'Lütfen bir takım adı yazın.' }) if team_name.empty?

      key = table_num.to_s
      existing = store.session['tables'][key]
      store.session['tables'][key] = {
        'number' => table_num,
        'teamName' => team_name,
        'joinedAt' => existing ? existing['joinedAt'] : now_ms,
        'updatedAt' => now_ms
      }
      store.persist
      store.broadcast_locked('table_joined')
      store.session['tables'][key]
    end
    return write_json(socket, 200, { ok: true, table: result, state: store.guest_state(table_num) })
  end

  if method == 'POST' && pathname == '/api/answer'
    table_num = body['tableNumber'].to_i
    text = sanitize_text(body['text'], 280)
    provided_team = sanitize_text(body['teamName'], 48)
    ans = store.synchronize do
      s = store.session
      q_num = body['questionNumber'] ? body['questionNumber'].to_i : s['currentQuestion'].to_i
      return write_json(socket, 400, { error: 'Geçersiz masa numarası.' }) if table_num < 1 || table_num > s['tableCount'].to_i
      return write_json(socket, 409, { error: 'Bu soru için cevap süresi kapandı.' }) unless s['questionOpen']
      return write_json(socket, 409, { error: "Şu an aktif soru Soru #{s['currentQuestion']}." }) if q_num != s['currentQuestion'].to_i
      return write_json(socket, 400, { error: 'Lütfen cevabınızı yazın.' }) if text.empty?

      t_key = table_num.to_s
      if !s['tables'][t_key]
        s['tables'][t_key] = {
          'number' => table_num,
          'teamName' => provided_team.empty? ? "Masa #{table_num}" : provided_team,
          'joinedAt' => now_ms,
          'updatedAt' => now_ms
        }
      elsif !provided_team.empty? && provided_team != s['tables'][t_key]['teamName']
        s['tables'][t_key]['teamName'] = provided_team
        s['tables'][t_key]['updatedAt'] = now_ms
      end

      team_name = s['tables'][t_key]['teamName']
      ans_id = "#{q_num}:#{table_num}"
      t = now_ms
      prev = s['answers'][ans_id]
      if prev
        revs = Array(prev['revisions']).last(19)
        revs << { 'text' => text, 'at' => t } if prev['text'] != text
        changed = prev['text'] != text
        s['answers'][ans_id] = prev.merge(
          'teamName' => team_name,
          'text' => text,
          'updatedAt' => t,
          'revisions' => revs,
          'status' => changed ? 'pending' : prev['status'],
          'points' => changed ? 0 : prev['points'],
          'gradedAt' => changed ? nil : prev['gradedAt']
        )
      else
        s['answers'][ans_id] = {
          'id' => ans_id,
          'questionNumber' => q_num,
          'tableNumber' => table_num,
          'teamName' => team_name,
          'text' => text,
          'submittedAt' => t,
          'updatedAt' => t,
          'revisions' => [{ 'text' => text, 'at' => t }],
          'status' => 'pending',
          'points' => 0,
          'gradedAt' => nil
        }
      end
      store.persist
      store.broadcast_locked('answer_submitted')
      s['answers'][ans_id]
    end
    return write_json(socket, 200, { ok: true, answer: ans, state: store.guest_state(table_num) })
  end

  if method == 'POST' && pathname == '/api/admin/auth'
    pin = body['pin'].to_s.strip
    return write_json(socket, 401, { error: 'Moderatör kodu hatalı.' }) unless pin == ADMIN_PIN

    return write_json(socket, 200, { ok: true, state: store.admin_state })
  end

  if pathname.start_with?('/api/admin/')
    return write_json(socket, 401, { error: 'Yetkisiz erişim. Moderatör kodunu girin.' }) unless headers['x-admin-pin'].to_s.strip == ADMIN_PIN

    if method == 'GET' && pathname == '/api/admin/state'
      return write_json(socket, 200, store.admin_state)
    end

    if method == 'POST' && pathname == '/api/admin/question'
      action = body['action'].to_s
      store.synchronize do
        s = store.session
        case action
        when 'next'
          nxt = s['currentQuestion'].to_i + 1
          s['currentQuestion'] = nxt
          s['questionOpen'] = true
          q = store.ensure_question_locked(nxt)
          q['label'] = sanitize_text(body['label'], 160)
          q['answerKey'] = sanitize_text(body['answerKey'], 160)
          q['points'] = clamp_int(body['points'] || 1, 1, 10)
          q['openedAt'] = now_ms
          q['lockedAt'] = nil
          store.persist
          store.broadcast_locked('question_next')
        when 'goto'
          target = clamp_int(body['questionNumber'] || 1, 1, 200)
          s['currentQuestion'] = target
          store.ensure_question_locked(target)
          s['questionOpen'] = body['open'] if body.key?('open')
          store.persist
          store.broadcast_locked('question_goto')
        when 'toggleLock'
          open = !!body['open']
          s['questionOpen'] = open
          q = store.ensure_question_locked(s['currentQuestion'])
          q['lockedAt'] = open ? nil : now_ms
          store.persist
          store.broadcast_locked(open ? 'question_opened' : 'question_locked')
        when 'updateMeta'
          target = clamp_int(body['questionNumber'] || s['currentQuestion'], 1, 200)
          q = store.ensure_question_locked(target)
          q['label'] = sanitize_text(body['label'], 160) if body['label'].is_a?(String)
          q['answerKey'] = sanitize_text(body['answerKey'], 160) if body['answerKey'].is_a?(String)
          if body.key?('points')
            new_pts = clamp_int(body['points'], 1, 10)
            q['points'] = new_pts
            s['answers'].each_value do |ans|
              ans['points'] = new_pts if ans['questionNumber'].to_i == target && ans['status'] == 'correct'
            end
          end
          store.persist
          store.broadcast_locked('question_meta')
        else
          return write_json(socket, 400, { error: 'Geçersiz soru işlemi.' })
        end
      end
      return write_json(socket, 200, { ok: true, state: store.admin_state })
    end

    if method == 'POST' && pathname == '/api/admin/grade'
      ids = body['ids'].is_a?(Array) ? body['ids'] : (body['id'] ? [body['id']] : [])
      status = body['status'].to_s
      return write_json(socket, 400, { error: 'Geçersiz değerlendirme durumu.' }) unless %w[correct wrong pending].include?(status)

      updated = store.synchronize do
        s = store.session
        t = now_ms
        count = 0
        ids.each do |id|
          ans = s['answers'][id.to_s]
          next unless ans

          q = store.ensure_question_locked(ans['questionNumber'])
          ans['status'] = status
          ans['points'] = if status == 'correct'
                            body.key?('points') ? clamp_int(body['points'], 0, 20) : (q['points'] || 1)
                          else
                            0
                          end
          ans['gradedAt'] = status == 'pending' ? nil : t
          count += 1
        end
        store.persist
        store.broadcast_locked('answers_graded')
        count
      end
      return write_json(socket, 200, { ok: true, updated: updated, state: store.admin_state })
    end

    if method == 'POST' && pathname == '/api/admin/session'
      action = body['action'].to_s
      store.synchronize do
        s = store.session
        case action
        when 'setRetention'
          hours = clamp_int(body['retentionHours'], MIN_RETENTION_HOURS, MAX_RETENTION_HOURS)
          s['retentionHours'] = hours
          s['expiresAt'] = s['createdAt'].to_i + hours * 3_600_000
          unless store.purge_expired_locked!
            store.persist
            store.broadcast_locked('retention_updated')
          end
        when 'reset'
          hours = clamp_int(body['retentionHours'] || s['retentionHours'], MIN_RETENTION_HOURS, MAX_RETENTION_HOURS)
          t_count = clamp_int(body['tableCount'] || s['tableCount'], 1, 100)
          fresh = store.create_fresh_session(hours, t_count)
          s.replace(fresh)
          store.persist
          store.broadcast_locked('session_reset')
        when 'renameTable'
          t_num = body['tableNumber'].to_i
          t_name = sanitize_text(body['teamName'], 48)
          return write_json(socket, 400, { error: 'Geçersiz masa numarası.' }) if t_num < 1 || t_num > s['tableCount'].to_i

          key = t_num.to_s
          final_name = t_name.empty? ? "Masa #{t_num}" : t_name
          s['tables'][key] = {
            'number' => t_num,
            'teamName' => final_name,
            'joinedAt' => s['tables'][key] ? s['tables'][key]['joinedAt'] : now_ms,
            'updatedAt' => now_ms
          }
          s['answers'].each_value do |ans|
            ans['teamName'] = final_name if ans['tableNumber'].to_i == t_num
          end
          store.persist
          store.broadcast_locked('table_renamed')
        else
          return write_json(socket, 400, { error: 'Geçersiz oturum işlemi.' })
        end
      end
      return write_json(socket, 200, { ok: true, state: store.admin_state })
    end
  end

  # Static files
  if method == 'GET'
    rel = case pathname
          when '/', '' then 'index.html'
          when '/admin', '/admin/' then 'admin.html'
          else pathname.sub(%r{^/+}, '')
          end
    full = File.expand_path(File.join(PUBLIC_DIR, rel))
    if full.start_with?(PUBLIC_DIR) && File.file?(full)
      ext = File.extname(full).downcase
      content = File.binread(full)
      return write_http_response(
        socket,
        200,
        'OK',
        { 'Content-Type' => MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control' => 'no-cache' },
        content
      )
    end
    return write_http_response(socket, 404, 'Not Found', { 'Content-Type' => 'text/plain; charset=utf-8' }, 'Sayfa bulunamadı')
  end

  write_json(socket, 404, { error: 'Endpoint bulunamadı.' })
rescue JSON::ParserError
  write_json(socket, 400, { error: 'Geçersiz JSON verisi.' })
rescue StandardError => e
  write_json(socket, 400, { error: e.message })
ensure
  socket.close rescue nil
end

if __FILE__ == $PROGRAM_NAME
  store = QuizStore.new(DATA_FILE)
  Thread.new do
    loop do
      sleep 25
      store.ping_sse_clients
    end
  end

  server = TCPServer.new(HOST, PORT)
  puts "\n✨ Community Hub Quiz Night yerel sunucusu hazır (Ruby)!"
  puts "   Misafir ekranı  : http://localhost:#{PORT}/"
  puts "   Moderatör paneli: http://localhost:#{PORT}/admin (Kod: #{ADMIN_PIN})"
  exp_time = Time.at(store.session['expiresAt'] / 1000.0).strftime('%H:%M:%S')
  puts "   Veri saklama    : #{store.session['retentionHours']} saat (Otomatik silinme: #{exp_time})\n\n"

  trap('INT') { exit 0 }
  trap('TERM') { exit 0 }

  loop do
    client = server.accept
    Thread.new(client) { |sock| handle_request(store, sock) }
  end
end
