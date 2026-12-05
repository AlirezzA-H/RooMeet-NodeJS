Optional HTTPS (needed for the microphone when you open the site from another device).
Put two files here and restart the server:
  certs/key.pem
  certs/cert.pem
Easiest way: install mkcert, then
  mkcert -install
  mkcert -key-file certs/key.pem -cert-file certs/cert.pem localhost 127.0.0.1 YOUR_LAN_IP
