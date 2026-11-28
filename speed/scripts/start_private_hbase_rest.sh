#!/usr/bin/env bash

set -euo pipefail
umask 077
CONF_SOURCE="${HBASE_CONF_SOURCE:-/etc/hbase/conf}"
CONF_DIR="${HOME}/sportfrenzy/config/hbase-rest-loopback"
PORT="${HBASE_REST_PORT:-18081}"
if [[ ! "$PORT" =~ ^[0-9]{4,5}$ ]]; then echo "Invalid REST port" >&2; exit 2; fi
if command -v ss >/dev/null && ss -ltnH "sport = :${PORT}" | grep -q .; then
  echo "Port ${PORT} is already in use. Do not launch a second REST server." >&2
  exit 2
fi
mkdir -p "$HOME/sportfrenzy/logs/hbase"
export HBASE_LOG_DIR="${HBASE_LOG_DIR:-$HOME/sportfrenzy/logs/hbase}"
if [[ ! -f "$CONF_SOURCE/hbase-site.xml" ]]; then
  echo "Missing $CONF_SOURCE/hbase-site.xml; set HBASE_CONF_SOURCE to your cluster's HBase config directory" >&2
  exit 1
fi
mkdir -p "$CONF_DIR"

cp -RL "$CONF_SOURCE"/. "$CONF_DIR"/
python3 - "$CONF_DIR/hbase-site.xml" <<'PY'
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
p = Path(sys.argv[1])
root = ET.parse(p).getroot()
if root.tag != 'configuration':
    raise SystemExit('Unexpected HBase configuration XML')
for key, value in [('hbase.rest.host', '127.0.0.1'),
                   ('hbase.rest.readonly', 'true'),
                   ('hbase.rest.info.port', '-1')]:
    prop = next((x for x in root.findall('property') if x.findtext('name') == key), None)
    if prop is None:
        prop = ET.SubElement(root, 'property')
        ET.SubElement(prop, 'name').text = key
    child = prop.find('value')
    if child is None: child = ET.SubElement(prop, 'value')
    child.text = value
ET.ElementTree(root).write(p, encoding='utf-8', xml_declaration=True)
print('Read-only private HBase REST config:', p)
PY
export HBASE_CONF_DIR="$CONF_DIR"
echo "Launching read-only HBase REST on 127.0.0.1:$PORT (verify with ss -ltnp)."
exec hbase rest start -p "$PORT" -ro -i -1
