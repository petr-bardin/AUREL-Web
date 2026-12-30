"""Browser integration checks. Run from AUREL-Web, synthetic audio only."""
import base64
import functools
import http.server
import subprocess
import threading
import time
from pathlib import Path

import imageio_ffmpeg
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / ".work"
WORK.mkdir(exist_ok=True)
WAV = WORK / "voice.wav"
M4A = WORK / "Совещание.m4a"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


def audio_files():
    if not WAV.exists():
        command = """
        Add-Type -AssemblyName System.Speech
        $tts = [System.Speech.Synthesis.SpeechSynthesizer]::new()
        $tts.SelectVoice("Microsoft Irina Desktop")
        $tts.SetOutputToWaveFile((Join-Path $PWD "voice.wav"))
        $tts.Speak("Добрый день. Сегодня мы проверяем запись голоса. Совещание начнётся завтра в десять утра.")
        $tts.Dispose()
        """
        subprocess.run(["powershell.exe", "-NoProfile", "-EncodedCommand",
                        base64.b64encode(command.encode("utf-16le")).decode()], cwd=WORK, check=True)
    for dst, args in [(M4A, ["-ar", "44100", "-c:a", "aac", "-b:a", "96k"]),
                      (WORK / "quiet.wav", ["-af", "volume=0"]),
                      (WORK / "voice.pcm", ["-ar", "16000", "-f", "f32le"])]:
        subprocess.run([FFMPEG, "-y", "-v", "error", "-i", WAV, *args, dst], check=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if not self.path.startswith("/aurel/"):
            return self.send_error(404)
        self.path = self.path[len("/aurel"):]
        super().do_GET()


def visit(browser, url):
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True,
                                  has_touch=True, locale="ru-RU")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("console", lambda msg: print(msg.type, msg.text[:190]) if msg.type in ("error", "warning") else None)
    context.on("request", lambda r: errors.append(r.url) if r.url.startswith("http") and
               (not r.url.startswith(url) or r.method != "GET") else None)
    page.goto(url)
    page.wait_for_selector("#offline.ready")
    page.evaluate("() => document.fonts.ready")
    return context, page, errors


def wait_for_result(page):
    page.wait_for_selector("#detail:not([hidden]) #retry:visible", timeout=60000)
    phrases = page.locator("#phrases").inner_text()
    print("Result", phrases, page.locator("#result").text_content(), flush=True)
    return phrases


def check_playback(page, target):
    for _ in range(40):
        status = page.evaluate("""() => {
            const a = document.querySelector('audio')
            return {pos:a.currentTime, paused:a.paused, error:a.error?.message, duration:a.duration}
        }""")
        if not status["paused"] and status["pos"] >= target:
            return
        time.sleep(.1)
    raise AssertionError(status)


def check_chromium(p, url):
    browser = p.chromium.launch(args=["--use-fake-device-for-media-stream",
                                      "--use-fake-ui-for-media-stream",
                                      "--use-file-for-fake-audio-capture=" + str(WAV)])
    context, page, errors = visit(browser, url)
    click = page.click
    click("#settings")
    assert "проектировщик" in page.input_value("#dictionary")
    page.fill("#dictionary", "Совещание\nголоса")
    click("#options-form .primary")
    context.set_offline(True)
    page.reload()
    page.wait_for_selector("#offline.ready")
    click("#settings")
    assert page.input_value("#dictionary") == "Совещание\nголоса"
    click("#options-form [data-close]")
    page.screenshot(path=WORK / "studio.png")
    print("Offline reload and dictionary OK", flush=True)

    with page.expect_file_chooser() as chooser:
        click("#import")
    chooser.value.set_files(M4A)
    first = wait_for_result(page)
    assert "Совещание" in first and "голоса" in first
    page.screenshot(path=WORK / "detail.png")
    click("#phrases button:last-child")
    check_playback(page, 5.7)
    click("#play")
    for item in ["text", "audio"]:
        with page.expect_download() as download:
            click("#export-" + item)
        data = download.value.path().read_bytes()
        if item == "text":
            assert "[00:05]" in data.decode("utf8") and "голоса" in data.decode("utf8")
        else:
            assert data == M4A.read_bytes()
    click("#retry")
    click("#cancel")
    assert wait_for_result(page) == first
    assert "остановлена" in page.text_content("#result")
    click("#edit")
    page.fill("#new-name", "План")
    click("#rename-form .primary")
    click("#back")
    page.fill("#search", "ГОЛОСА")
    click(".row .icon")
    click("#favorites")
    assert "План" in page.inner_text("#list")
    page.screenshot(path=WORK / "archive.png")
    click("#home")
    print("M4A import, playback, exports, cancellation and search OK", flush=True)

    click("#record")
    page.wait_for_selector("#studio[data-mode=recording]", timeout=6000)
    page.wait_for_timeout(2600)
    click("#marker")
    click("#record")
    page.wait_for_selector("#studio[data-mode=paused]")
    paused = page.text_content("#clock")
    page.wait_for_timeout(1300)
    assert page.text_content("#clock") == paused
    click("#record")
    page.wait_for_timeout(2400)
    page.screenshot(path=WORK / "recording.png")
    page.wait_for_timeout(6100)
    click("#stop")
    output = wait_for_result(page)
    assert output and "утра" in output
    assert page.locator("#markers button").count() == 1
    assert page.text_content("#duration") in ("00:10", "00:11", "00:12")
    page.reload()
    page.wait_for_selector("#offline.ready")
    click("#archive")
    page.wait_for_selector(".row")
    assert page.locator(".row").count() == 2
    click(".row:first-child .entry")
    page.wait_for_selector("#detail:visible #phrases button")
    assert page.inner_text("#phrases") == output
    assert page.locator("#markers button").count() == 1
    click("#markers button")
    check_playback(page, 3)
    click("#delete")
    click("#remove")
    page.wait_for_selector("#library:visible .row")
    assert page.locator(".row").count() == 1
    click(".entry")
    page.wait_for_selector("#detail:visible #phrases button")
    assert first == page.inner_text("#phrases")

    # A corrupt model must not overwrite the transcript or require clearing site data.
    page.evaluate("""async () => {
      const cache = await caches.open((await caches.keys()).find(name => name.startsWith('aurel-web:')))
      await cache.put('./assets/en-ru-uk.tzf.05.pack', new Response('corrupt'))
    }""")
    click("#retry")
    assert wait_for_result(page) == first
    assert "Сохранён предыдущий текст" in page.text_content("#result")
    context.set_offline(False)
    page.reload()
    page.wait_for_selector("#offline.ready")
    context.set_offline(True)
    click("#archive")
    click(".entry")
    page.wait_for_selector("#detail:visible #phrases button")
    click("#retry")
    assert wait_for_result(page) == first
    assert not page.text_content("#result")
    print("Model repair and transcript preservation OK", flush=True)
    click("#back")
    print("Mic, marker, pause/resume, persistence and deletion OK", flush=True)

    page.evaluate("Object.defineProperty(window, 'AudioDecoder', {value: undefined})")
    page.wait_for_selector("#library")
    page.set_input_files("#file", M4A)
    assert "Совещание" in wait_for_result(page)
    click("#back")
    page.wait_for_selector("#library")
    page.set_input_files("#file", WORK / "quiet.wav")
    assert not wait_for_result(page)
    assert "Речь не найдена" in page.text_content("#result")
    click("#back")
    page.wait_for_selector("#library")
    page.set_input_files("#file", {"name": "broken.m4a", "mimeType": "audio/mp4", "buffer": b"not audio"})
    assert not wait_for_result(page)
    assert "Не удалось прочитать" in page.text_content("#result")
    assert not errors, errors
    print("Fallback, silence, invalid file, no external requests OK")
    browser.close()


def check_webkit(p, url):
    browser = p.webkit.launch()
    context, page, errors = visit(browser, url)
    context.set_offline(True)
    page.reload()
    page.wait_for_selector("#offline.ready")
    # Playwright's Windows WebKit omits Web Audio and MediaRecorder. Feed synthetic
    # mono PCM to the real worker and check that the Russian model runs offline.
    page.evaluate("document.body.appendChild(document.createElement('input')).type='file'")
    page.set_input_files("body > input:not(#file)", WORK / "voice.pcm")
    result = page.evaluate("""async () => {
      const samples = new Float32Array(await document.querySelector('body > input:not(#file)').files[0].arrayBuffer())
      const worker = new Worker('./recognizer.js')
      const send = data => new Promise((ok, fail) => {
        worker.onmessage = event => event.data.error ? fail(Error('worker error')) : ok(event.data)
        worker.onerror = fail
        worker.postMessage(data)
      })
      await send({type: 'start'})
      await send({type: 'pcm', samples})
      return await send({type: 'finish'})
    }""")
    assert "Совещание" in str(result), result
    print("WebKit offline worker", result)
    page.click("#info")
    page.click("#about button")
    page.click("#archive")
    page.wait_for_selector("#empty")
    assert not errors, errors
    browser.close()


if __name__ == "__main__":
    audio_files()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "docs"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/aurel/"
    with sync_playwright() as playwright:
        check_webkit(playwright, url)
        check_chromium(playwright, url)
    server.shutdown()
