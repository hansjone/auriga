#pragma once

/* Proxy port, DSH host port, then 128-bit nonce. No terminating NUL
 * required: kernel paths and the creation callback use counted strings. */
#define AG_TICKET_CHARS 42

typedef struct _AG_TICKET {
    unsigned short port, dsh;
    unsigned char nonce[16];
} AG_TICKET;

static int AgParse(const unsigned short *s, unsigned int length, AG_TICKET *out)
{
    AG_TICKET t = {0};
    unsigned int i;
    if (length != AG_TICKET_CHARS || s[4] != '-' || s[9] != '-') return 0;
    for (i = 0; i < AG_TICKET_CHARS; i++) {
        unsigned int n;
        if (i == 4 || i == 9) continue;
        if (s[i] >= '0' && s[i] <= '9') n = s[i] - '0';
        else if (s[i] >= 'a' && s[i] <= 'f') n = s[i] - 'a' + 10;
        else return 0;
        if (i < 4) t.port = (unsigned short)(t.port * 16u + n);
        else if (i < 9) t.dsh = (unsigned short)(t.dsh * 16u + n);
        else {
            unsigned int idx = (i - 10) / 2;
            t.nonce[idx] = (unsigned char)(t.nonce[idx] * 16u + n);
        }
    }
    if (!t.port || !t.dsh || t.port == t.dsh) return 0;
    *out = t;
    return 1;
}

/* Node spawn quotes argv[0] when the path contains blanks. Only the first
 * flag can consume a ticket: seeing the same URL in a later data argument
 * or in another child's diagnostic text never opts that child in. */
static int AgCommand(const unsigned short *s, unsigned int length, const AG_TICKET *expected)
{
    static const unsigned short prefix[] = L"--import=file:///";
    static const unsigned short suffix[] = L"/strict-windows-bound.mjs?auriga=";
    const unsigned int n = sizeof(suffix)/sizeof(*suffix) - 1;
    unsigned int i = 0, j;
    AG_TICKET actual;
    if (!s || !length) return 0;
    if (*s == '"') {
        i++;
        while (i < length && s[i] != '"') ++i;
        if (i == length) return 0;
        ++i;
    } else {
        while (i < length && s[i] != ' ' && s[i] != '\t') ++i;
    }
    while (i < length && (s[i] == ' ' || s[i] == '\t')) ++i;
    for (j = 0; j < sizeof(prefix)/sizeof(*prefix) - 1; ++j, ++i)
        if (i == length || s[i] != prefix[j]) return 0;
    while (i < length && s[i] != ' ' && s[i] != '\t') ++i;
    if (i < n + AG_TICKET_CHARS) return 0;
    i -= n + AG_TICKET_CHARS;
    for (j = 0; j < n; ++j)
        if (s[i+j] != suffix[j]) return 0;
    if (!AgParse(s + i + n,AG_TICKET_CHARS,&actual)) return 0;
    if (expected->port != actual.port || expected->dsh != actual.dsh) return 0;
    for (j = 0; j < sizeof(actual.nonce); ++j)
        if (expected->nonce[j] != actual.nonce[j]) return 0;
    return 1;
}

static int AgV6Local(const unsigned char *addr)
{
    unsigned int i;
    for (i = 0; i < 10; ++i) if (addr[i] != 0) return 0;
    if (addr[10] == 255 && addr[11] == 255)
        return addr[12] == 127 && !addr[13] && !addr[14] && addr[15] == 1;
    return !addr[10] && !addr[11] && !addr[12] && !addr[13] && !addr[14] && addr[15] == 1 ? 2 : 0;
}

/* A closed lease is represented by a zero port. Never let a surviving
 * descendant regain network access when its owner or its DSH exits. */
static int AgAllow(unsigned short port, unsigned short dsh, unsigned char protocol,
                   int local, unsigned short servicePort, int inbound)
{
    if (!port || !servicePort || protocol != 6 || !local) return 0;
    if (inbound) return servicePort == dsh;
    return local == 1 && (servicePort == port || servicePort == dsh);
}
