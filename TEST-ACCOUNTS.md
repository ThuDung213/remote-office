# Test accounts (for development only)

Three throwaway accounts live in the database so you can open several browser
windows and try things that need more than one person: video, poke, emotes,
meeting view, room bookings.

| Email                 | Password   | Display name  |
| --------------------- | ---------- | ------------- |
| tester1@example.com   | test1234   | Tester One    |
| tester2@example.com   | test1234   | Tester Two    |
| tester3@example.com   | test1234   | Tester Three  |

These are not real people and the password is deliberately weak - never reuse
it for anything else. To open two at once in the same browser, use a different
address for each window (e.g. http://localhost:3000 and http://127.0.0.1:3000),
because the login cookie is per address.

Recreate them any time with:

    for e in tester1 tester2 tester3; do
      curl -s -X POST http://localhost:3000/api/register \
        -H 'Content-Type: application/json' \
        -d "{\"email\":\"$e@example.com\",\"password\":\"test1234\",\"displayName\":\"$e\"}"
    done
