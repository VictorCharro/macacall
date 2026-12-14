#!/usr/bin/env bash
# Instala o servidor LiveKit do MacaCall numa VM (Oracle Cloud, Ubuntu ou
# Oracle Linux). Roda de novo sem medo: reaproveita a chave já gerada.
#
#   DOMAIN=voz.seudominio.com ./install.sh   # com domínio próprio
#   ./install.sh                             # sem domínio: usa <ip>.sslip.io
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || die "Docker não está instalado. Instale com: curl -fsSL https://get.docker.com | sudo sh"
docker compose version >/dev/null 2>&1 || die "Falta o plugin 'docker compose'."
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
DOCKER="docker"; docker ps >/dev/null 2>&1 || DOCKER="$SUDO docker"

# --- Portas ocupadas? (ex.: outro site já usando 80/443 na mesma VM)
say "Conferindo portas livres"
busy=""
for p in 80 443 7880 7881; do
  if $SUDO ss -Hltn "sport = :$p" | grep -q .; then busy="$busy tcp/$p"; fi
done
for p in 7882 3478; do
  if $SUDO ss -Hlun "sport = :$p" | grep -q .; then busy="$busy udp/$p"; fi
done
if [ -n "$busy" ] && ! $DOCKER ps --format '{{.Names}}' | grep -q livekit; then
  $SUDO ss -ltnup | grep -E ':(80|443|7880|7881|7882|3478)\b' || true
  die "Portas já em uso:$busy. Me manda essa saída que eu ajusto."
fi

# --- Domínio
IP="$(curl -fsS4 https://ifconfig.me || curl -fsS4 https://api.ipify.org)"
[ -n "$IP" ] || die "Não consegui descobrir o IP público."
DOMAIN="${DOMAIN:-$(echo "$IP" | tr . -).sslip.io}"
say "Domínio: $DOMAIN (IP $IP)"

# --- Chave e segredo (gerados uma vez, ficam em .keys)
if [ ! -f .keys ]; then
  KEY="API$(openssl rand -hex 6)"
  SECRET="$(openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-48)"
  printf 'KEY=%s\nSECRET=%s\n' "$KEY" "$SECRET" > .keys
  chmod 600 .keys
fi
# shellcheck disable=SC1091
. ./.keys

cat > livekit.yaml <<YAML
port: 7880
logging:
  level: info
rtc:
  tcp_port: 7881          # fallback quando UDP é bloqueado
  udp_port: 7882          # todo o tráfego de mídia numa porta UDP só
  use_external_ip: true
  # Banda: transmissões até 4K/60 passam direto (o servidor só repassa,
  # não recodifica), então não limitamos aqui.
turn:
  enabled: true
  domain: $DOMAIN
  udp_port: 3478          # TURN pra quem está atrás de rede chata
room:
  empty_timeout: 300
keys:
  $KEY: $SECRET
YAML

cat > Caddyfile <<CADDY
$DOMAIN {
  reverse_proxy 127.0.0.1:7880
}
CADDY

# --- Firewall da própria VM (as imagens da Oracle bloqueiam tudo menos 22)
say "Liberando portas no firewall da VM"
if command -v firewall-cmd >/dev/null && $SUDO firewall-cmd --state >/dev/null 2>&1; then
  for r in 80/tcp 443/tcp 7881/tcp 7882/udp 3478/udp; do $SUDO firewall-cmd -q --permanent --add-port=$r; done
  $SUDO firewall-cmd -q --reload
elif command -v iptables >/dev/null; then
  # Entra antes da regra REJECT final que a Oracle coloca.
  add() {
    $SUDO iptables -C INPUT -p "$1" --dport "$2" -j ACCEPT 2>/dev/null && return
    n="$($SUDO iptables -L INPUT --line-numbers -n | awk '/REJECT/{print $1; exit}')"
    if [ -n "$n" ]; then $SUDO iptables -I INPUT "$n" -p "$1" --dport "$2" -j ACCEPT
    else $SUDO iptables -A INPUT -p "$1" --dport "$2" -j ACCEPT; fi
  }
  add tcp 80; add tcp 443; add tcp 7881; add udp 7882; add udp 3478
  if command -v netfilter-persistent >/dev/null; then $SUDO netfilter-persistent save >/dev/null
  else $SUDO sh -c 'iptables-save > /etc/iptables/rules.v4' 2>/dev/null || true; fi
fi

say "Subindo LiveKit + Caddy"
$DOCKER compose pull -q
$DOCKER compose up -d

say "Esperando o HTTPS (pode levar até 1 minuto na primeira vez)"
ok=""
for _ in $(seq 1 30); do
  if curl -fsS "https://$DOMAIN" >/dev/null 2>&1; then ok=1; break; fi
  sleep 3
done
[ -n "$ok" ] || { $DOCKER compose logs --tail 30 caddy; die "HTTPS não respondeu. Confira as portas 80/443 na Security List da Oracle."; }

cat <<DONE

$(printf '\033[1;32m')Pronto! Servidor no ar.$(printf '\033[0m')

Coloque estes 3 valores na Vercel (projeto macacall > Settings >
Environment Variables, ambiente Production), substituindo os antigos:

  LIVEKIT_URL         wss://$DOMAIN
  LIVEKIT_API_KEY     $KEY
  LIVEKIT_API_SECRET  $SECRET

(Pra ver de novo depois: cat $(pwd)/.keys)
DONE
