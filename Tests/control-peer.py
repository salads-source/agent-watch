#!/usr/bin/python3
"""A pipe-only WebSocket test peer for the app's 'codex app-server proxy' mode."""
import base64
import hashlib
import json
import os
import struct
import sys

reader = sys.stdin.buffer
writer = sys.stdout.buffer

def transmit(data):
    writer.write(data)
    writer.flush()

def frame(data, flag=0x81):
    n = len(data)
    if n < 126:
        header = bytes((flag, n))
    elif n < 65536:
        header = struct.pack('>BBH', flag, 126, n)
    else:
        header = struct.pack('>BBQ', flag, 127, n)
    return header + data

def receive(opcode):
    code, size = reader.read(2)
    assert code == (0x80 | opcode) and size >= 128
    length = size & 127
    if length >= 126:
        length = int.from_bytes(reader.read(2 if length == 126 else 8), 'big')
    mask = reader.read(4)
    content = reader.read(length)
    assert len(content) == length
    return bytes(ch ^ mask[i % 4] for i, ch in enumerate(content))

mode = os.environ.get('WATCH_TEST_TRANSPORT')
if mode and sys.argv[1:] == ['app-server','--stdio']:
    for line in reader:
        transmit(line)
    sys.exit()
assert sys.argv[1:] == ['app-server','proxy']
if mode == 'unavailable':
    sys.exit(1)
assert reader.readline() == b'GET / HTTP/1.1\r\n'
headers = {}
for line in iter(reader.readline,b'\r\n'):
    field,value = line.split(b':',1)
    headers[field.lower()] = value.strip()
token = headers[b'sec-websocket-key'] + b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
accept = base64.b64encode(hashlib.sha1(token).digest())
transmit(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n')
transmit(b'Connection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + b'\r\n\r\n')
if mode == 'available':
    transmit(frame(receive(1)))
    assert receive(8) == b''
    sys.exit()
for i,size in enumerate([1, 370, 85000]):
    payload = json.loads(receive(1))
    assert payload['id']==i and payload['params']['text']=='x'*size
    reply = json.dumps({'id':i, 'result':{'text':'🐈'+'y'*size}},ensure_ascii=False).encode()
    if i == 0:
        split = reply.index('🐈'.encode())+1
        transmit(frame(reply[:split],1)+frame(b'office',0x89))
        assert receive(10)==b'office'
        transmit(frame(reply[split:],0x80))
    else:
        packet = frame(reply)
        for start in range(0,len(packet),1307):
            transmit(packet[start:start+1307])
transmit(frame(b'{"method":"done"}'))
assert receive(8)==b''
