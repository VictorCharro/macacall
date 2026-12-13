// macacall-audiocap: captura o áudio de programas específicos no Windows e
// escreve PCM cru no stdout, pro app desktop mandar pra transmissão.
//
// Por que existe: "compartilhar o áudio do PC" pelo Chrome/Electron captura
// a mistura inteira do Windows -- inclusive a voz da própria call, que volta
// pra quem assiste como eco. O Windows (10 21H2+/11) tem "process loopback"
// (ActivateAudioInterfaceAsync + AUDIOCLIENT_ACTIVATION_PARAMS), que captura
// só uma árvore de processos ou tudo menos ela, mas nem o Chromium nem o
// Electron expõem isso. Daí este executável.
//
// Uso:
//   macacall-audiocap --foreground   (janela em primeiro plano, pro overlay)
//   macacall-audiocap --list
//       JSON no stdout: [{"pid":123,"exe":"chrome.exe","name":"Google Chrome"}]
//       com cada processo que tem sessão de áudio no dispositivo padrão.
//   macacall-audiocap --capture include <pid>
//   macacall-audiocap --capture exclude <pid>
//       PCM s16le, 48000 Hz, 2 canais no stdout. Escreve "READY" no stderr
//       quando a captura começou; sai quando o stdin fecha (o app morreu).
//       Código de saída 2 = Windows recusou o process loopback.
//
// Escrito do zero pro MacaCall (ideia estudada no Go Live / group-sharescreen,
// sem código dele).

#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <windows.h>
#include <initguid.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audiopolicy.h>
#include <fcntl.h>
#include <io.h>
#include <psapi.h>
#include <stdio.h>
#include <string>
#include <vector>
#include <map>

// ---- Definições do process loopback (nem todo SDK/mingw tem esses headers) --
typedef enum {
  MC_ACTIVATION_TYPE_DEFAULT = 0,
  MC_ACTIVATION_TYPE_PROCESS_LOOPBACK = 1,
} MC_ACTIVATION_TYPE;

typedef enum {
  MC_LOOPBACK_INCLUDE_TREE = 0,
  MC_LOOPBACK_EXCLUDE_TREE = 1,
} MC_LOOPBACK_MODE;

typedef struct {
  DWORD TargetProcessId;
  MC_LOOPBACK_MODE ProcessLoopbackMode;
} MC_PROCESS_LOOPBACK_PARAMS;

typedef struct {
  MC_ACTIVATION_TYPE ActivationType;
  MC_PROCESS_LOOPBACK_PARAMS ProcessLoopbackParams;
} MC_ACTIVATION_PARAMS;

static const wchar_t* kProcessLoopbackDevice = L"VAD\\Process_Loopback";

static const int kRate = 48000;
static const int kChannels = 2;

// ---------------------------------------------------------------------------

static void writeAll(HANDLE out, const void* data, DWORD len) {
  const char* p = static_cast<const char*>(data);
  while (len > 0) {
    DWORD wrote = 0;
    if (!WriteFile(out, p, len, &wrote, nullptr) || wrote == 0) ExitProcess(0);
    p += wrote;
    len -= wrote;
  }
}

static std::string toUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string s(n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &s[0], n, nullptr, nullptr);
  return s;
}

static std::string jsonEscape(const std::string& s) {
  std::string o;
  for (unsigned char c : s) {
    if (c == '"' || c == '\\') { o += '\\'; o += (char)c; }
    else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); o += b; }
    else o += (char)c;
  }
  return o;
}

static std::wstring processPath(DWORD pid) {
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return {};
  wchar_t buf[MAX_PATH * 2];
  DWORD size = sizeof(buf) / sizeof(buf[0]);
  std::wstring path;
  if (QueryFullProcessImageNameW(h, 0, buf, &size)) path.assign(buf, size);
  CloseHandle(h);
  return path;
}

// "Google Chrome" em vez de "chrome.exe", quando o executável diz o nome.
static std::wstring friendlyName(const std::wstring& path) {
  DWORD dummy = 0;
  DWORD size = GetFileVersionInfoSizeW(path.c_str(), &dummy);
  if (size == 0) return {};
  std::vector<BYTE> data(size);
  if (!GetFileVersionInfoW(path.c_str(), 0, size, data.data())) return {};
  struct LangCp { WORD lang; WORD cp; }* tr = nullptr;
  UINT trLen = 0;
  if (!VerQueryValueW(data.data(), L"\\VarFileInfo\\Translation", (void**)&tr, &trLen) || trLen < sizeof(LangCp))
    return {};
  wchar_t key[64];
  swprintf(key, 64, L"\\StringFileInfo\\%04x%04x\\FileDescription", tr[0].lang, tr[0].cp);
  wchar_t* value = nullptr;
  UINT len = 0;
  if (VerQueryValueW(data.data(), key, (void**)&value, &len) && len > 1) return std::wstring(value);
  return {};
}

static int listSessions() {
  IMMDeviceEnumerator* en = nullptr;
  if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                              __uuidof(IMMDeviceEnumerator), (void**)&en))) {
    printf("[]\n");
    return 0;
  }
  std::map<DWORD, bool> seen;
  std::string json = "[";
  bool first = true;

  // Sessões de todos os dispositivos de saída ativos, não só o padrão.
  IMMDeviceCollection* devices = nullptr;
  UINT count = 0;
  if (SUCCEEDED(en->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &devices))) devices->GetCount(&count);
  for (UINT d = 0; d < count; d++) {
    IMMDevice* dev = nullptr;
    if (FAILED(devices->Item(d, &dev))) continue;
    IAudioSessionManager2* mgr = nullptr;
    if (SUCCEEDED(dev->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr, (void**)&mgr))) {
      IAudioSessionEnumerator* sessions = nullptr;
      if (SUCCEEDED(mgr->GetSessionEnumerator(&sessions))) {
        int n = 0;
        sessions->GetCount(&n);
        for (int i = 0; i < n; i++) {
          IAudioSessionControl* ctl = nullptr;
          if (FAILED(sessions->GetSession(i, &ctl))) continue;
          IAudioSessionControl2* ctl2 = nullptr;
          if (SUCCEEDED(ctl->QueryInterface(__uuidof(IAudioSessionControl2), (void**)&ctl2))) {
            DWORD pid = 0;
            AudioSessionState state = AudioSessionStateExpired;
            ctl2->GetProcessId(&pid);
            ctl2->GetState(&state);
            if (pid != 0 && state != AudioSessionStateExpired && !seen[pid]) {
              seen[pid] = true;
              std::wstring path = processPath(pid);
              if (!path.empty()) {
                size_t slash = path.find_last_of(L"\\/");
                std::wstring exe = slash == std::wstring::npos ? path : path.substr(slash + 1);
                std::wstring name = friendlyName(path);
                if (name.empty()) name = exe;
                if (!first) json += ",";
                first = false;
                char head[32];
                snprintf(head, sizeof head, "{\"pid\":%lu,", (unsigned long)pid);
                json += head;
                json += "\"exe\":\"" + jsonEscape(toUtf8(exe)) + "\",";
                json += "\"name\":\"" + jsonEscape(toUtf8(name)) + "\"}";
              }
            }
            ctl2->Release();
          }
          ctl->Release();
        }
        sessions->Release();
      }
      mgr->Release();
    }
    dev->Release();
  }
  if (devices) devices->Release();
  en->Release();
  json += "]\n";
  fwrite(json.data(), 1, json.size(), stdout);
  fflush(stdout);
  return 0;
}

// ---- Ativação assíncrona do process loopback -------------------------------

class ActivationHandler : public IActivateAudioInterfaceCompletionHandler, public IAgileObject {
 public:
  HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  HRESULT result = E_FAIL;
  IAudioClient* client = nullptr;

  ULONG STDMETHODCALLTYPE AddRef() override { return 1; }
  ULONG STDMETHODCALLTYPE Release() override { return 1; }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** out) override {
    if (riid == __uuidof(IUnknown) || riid == __uuidof(IActivateAudioInterfaceCompletionHandler)) {
      *out = static_cast<IActivateAudioInterfaceCompletionHandler*>(this);
      return S_OK;
    }
    if (riid == __uuidof(IAgileObject)) {
      *out = static_cast<IAgileObject*>(this);
      return S_OK;
    }
    *out = nullptr;
    return E_NOINTERFACE;
  }
  HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation* op) override {
    IUnknown* unk = nullptr;
    HRESULT activateResult = E_FAIL;
    HRESULT hr = op->GetActivateResult(&activateResult, &unk);
    if (SUCCEEDED(hr) && SUCCEEDED(activateResult) && unk) {
      hr = unk->QueryInterface(__uuidof(IAudioClient), (void**)&client);
      unk->Release();
      result = hr;
    } else {
      result = FAILED(hr) ? hr : activateResult;
    }
    SetEvent(done);
    return S_OK;
  }
};

static DWORD WINAPI watchStdin(LPVOID) {
  // O app fecha o stdin (ou morre) -> paramos.
  char buf[64];
  DWORD read = 0;
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  while (ReadFile(in, buf, sizeof buf, &read, nullptr) && read > 0) {
  }
  ExitProcess(0);
  return 0;
}

static int capture(bool include, DWORD pid) {
  MC_ACTIVATION_PARAMS params = {};
  params.ActivationType = MC_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.TargetProcessId = pid;
  params.ProcessLoopbackParams.ProcessLoopbackMode = include ? MC_LOOPBACK_INCLUDE_TREE : MC_LOOPBACK_EXCLUDE_TREE;

  PROPVARIANT pv;
  PropVariantInit(&pv);
  pv.vt = VT_BLOB;
  pv.blob.cbSize = sizeof(params);
  pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

  ActivationHandler handler;
  IActivateAudioInterfaceAsyncOperation* op = nullptr;
  HRESULT hr = ActivateAudioInterfaceAsync(kProcessLoopbackDevice, __uuidof(IAudioClient), &pv, &handler, &op);
  if (FAILED(hr)) {
    fprintf(stderr, "ACTIVATE_FAILED 0x%08lx\n", (unsigned long)hr);
    return 2;
  }
  WaitForSingleObject(handler.done, 10000);
  if (op) op->Release();
  if (FAILED(handler.result) || !handler.client) {
    fprintf(stderr, "ACTIVATE_FAILED 0x%08lx\n", (unsigned long)handler.result);
    return 2;
  }
  IAudioClient* client = handler.client;

  // Process loopback não negocia formato (GetMixFormat dá E_NOTIMPL): a gente
  // diz qual quer e o Windows converte.
  WAVEFORMATEX fmt = {};
  fmt.wFormatTag = WAVE_FORMAT_PCM;
  fmt.nChannels = kChannels;
  fmt.nSamplesPerSec = kRate;
  fmt.wBitsPerSample = 16;
  fmt.nBlockAlign = fmt.nChannels * fmt.wBitsPerSample / 8;
  fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;

  const REFERENCE_TIME bufferDuration = 200000;  // 20 ms
  hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                          AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                              AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                          bufferDuration, 0, &fmt, nullptr);
  if (FAILED(hr)) {
    fprintf(stderr, "INIT_FAILED 0x%08lx\n", (unsigned long)hr);
    return 2;
  }

  HANDLE ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  client->SetEventHandle(ready);
  IAudioCaptureClient* cap = nullptr;
  hr = client->GetService(__uuidof(IAudioCaptureClient), (void**)&cap);
  if (FAILED(hr)) {
    fprintf(stderr, "SERVICE_FAILED 0x%08lx\n", (unsigned long)hr);
    return 2;
  }
  hr = client->Start();
  if (FAILED(hr)) {
    fprintf(stderr, "START_FAILED 0x%08lx\n", (unsigned long)hr);
    return 2;
  }

  CreateThread(nullptr, 0, watchStdin, nullptr, 0, nullptr);
  fprintf(stderr, "READY\n");
  fflush(stderr);

  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  std::vector<BYTE> silence;
  for (;;) {
    WaitForSingleObject(ready, 100);
    UINT32 frames = 0;
    while (SUCCEEDED(cap->GetNextPacketSize(&frames)) && frames > 0) {
      BYTE* data = nullptr;
      DWORD flags = 0;
      if (FAILED(cap->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) break;
      DWORD bytes = frames * fmt.nBlockAlign;
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
        if (silence.size() < bytes) silence.assign(bytes, 0);
        writeAll(out, silence.data(), bytes);
      } else {
        writeAll(out, data, bytes);
      }
      cap->ReleaseBuffer(frames);
    }
  }
}

// --foreground: a cada 500 ms olha qual janela está em primeiro plano e
// imprime uma linha JSON quando muda:
// {"pid":123,"exe":"jogo.exe","full":true,"title":"Jogo","desc":"Jogo"}.
// title = título da janela; desc = FileDescription do exe (o "Jogando agora"
// usa um dos dois como nome do jogo).
// "full" = a janela cobre o monitor inteiro (tela cheia ou sem borda). O
// MacaCall usa isso pra mostrar o overlay só com jogo na frente. Sai
// quando o stdin fecha (o MacaCall fechou).
static DWORD WINAPI stdinWatch(LPVOID) {
  char buf[64];
  DWORD n = 0;
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  while (ReadFile(in, buf, sizeof buf, &n, nullptr) && n > 0) {
  }
  ExitProcess(0);
  return 0;
}

static int watchForeground() {
  CreateThread(nullptr, 0, stdinWatch, nullptr, 0, nullptr);
  std::string last;
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  DWORD descPid = 0;
  std::wstring desc;
  for (;;) {
    HWND hwnd = GetForegroundWindow();
    DWORD pid = 0;
    bool full = false;
    std::wstring exe;
    std::wstring title;
    std::wstring fullPath;
    if (hwnd) {
      GetWindowThreadProcessId(hwnd, &pid);
      RECT wr{};
      MONITORINFO mi{};
      mi.cbSize = sizeof mi;
      HMONITOR mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
      if (GetWindowRect(hwnd, &wr) && mon && GetMonitorInfoW(mon, &mi)) {
        const RECT& m = mi.rcMonitor;
        full = wr.left <= m.left && wr.top <= m.top && wr.right >= m.right && wr.bottom >= m.bottom;
      }
      // Área de trabalho/barra de tarefas também "cobrem" o monitor.
      wchar_t cls[64] = {0};
      GetClassNameW(hwnd, cls, 63);
      if (wcscmp(cls, L"Progman") == 0 || wcscmp(cls, L"WorkerW") == 0 || wcscmp(cls, L"Shell_TrayWnd") == 0) full = false;
      std::wstring path = processPath(pid);
      size_t slash = path.find_last_of(L"\\/");
      exe = slash == std::wstring::npos ? path : path.substr(slash + 1);
      fullPath = path;
      wchar_t t[128] = {0};
      GetWindowTextW(hwnd, t, 127);
      title = t;
      // Nome do exe só muda quando muda o processo: lê uma vez por pid.
      if (pid != descPid) {
        descPid = pid;
        desc = path.empty() ? std::wstring() : friendlyName(path);
      }
    }
    std::string line = "{\"pid\":" + std::to_string(pid) + ",\"exe\":\"" + jsonEscape(toUtf8(exe)) +
                       "\",\"full\":" + (full ? "true" : "false") + ",\"title\":\"" +
                       jsonEscape(toUtf8(title)) + "\",\"desc\":\"" + jsonEscape(toUtf8(desc)) +
                       "\",\"path\":\"" + jsonEscape(toUtf8(fullPath)) + "\"}\n";
    if (line != last) {
      last = line;
      writeAll(out, line.data(), (DWORD)line.size());
    }
    Sleep(500);
  }
}

int wmain(int argc, wchar_t** argv) {
  _setmode(_fileno(stdout), _O_BINARY);
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;

  if (argc >= 2 && wcscmp(argv[1], L"--list") == 0) return listSessions();
  if (argc >= 2 && wcscmp(argv[1], L"--foreground") == 0) return watchForeground();

  if (argc >= 4 && wcscmp(argv[1], L"--capture") == 0) {
    bool include = wcscmp(argv[2], L"include") == 0;
    bool exclude = wcscmp(argv[2], L"exclude") == 0;
    DWORD pid = (DWORD)wcstoul(argv[3], nullptr, 10);
    if ((include || exclude) && pid != 0) return capture(include, pid);
  }

  fprintf(stderr, "uso: macacall-audiocap --list | --foreground | --capture include|exclude <pid>\n");
  return 1;
}
