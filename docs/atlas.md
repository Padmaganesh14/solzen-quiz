# MongoDB Atlas setup

1. Create a cluster at <https://cloud.mongodb.com> (the free M0 tier is fine for development). Atlas clusters are replica sets, which the app needs for transactions.
2. **Database Access** → *Add New Database User*:
   - Use password authentication.
   - Grant *Read and write to any database*, or better, a custom role limited to the `tuition_portal` database.
   - Usernames and passwords are case-sensitive. URL-encode special characters in the password (`@` → `%40`, `:` → `%3A`, `/` → `%2F`).
3. **Network Access**: add your development IP, plus the outbound IPs of your Render service in production. Avoid `0.0.0.0/0` in production.
4. **Connect** → *Drivers* → copy the `mongodb+srv://` string and add the database name:

   ```
   MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/tuition_portal?retryWrites=true&w=majority
   ```

5. Put it in `server/.env` (never commit this file), then run `npm run seed` for demo data and `npm run dev:server`.

Indexes, including the unique indexes that enforce deduplication and locking, are created automatically on startup.

## Troubleshooting

| Error | Cause / fix |
|---|---|
| `querySrv ECONNREFUSED` | Your OS DNS resolver (often a local proxy or VPN at `127.0.0.1`) refuses SRV lookups. Set `DNS_SERVERS=8.8.8.8,1.1.1.1` in `server/.env`, or use the non-SRV `mongodb://` string from Atlas. |
| `bad auth : authentication failed` | The username or password doesn't match a **Database Access** user. Atlas login credentials are different from database users. Reset the user's password in Atlas and URL-encode special characters. |
| Server selection timeout | Your IP isn't in **Network Access**. |
