/* Portable, no driver installation needed. */
#include <assert.h>
#include "policy.h"

int main(void)
{
    const unsigned char loopback[16] = {0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1};
    const unsigned char mapped[16] = {0,0,0,0,0,0,0,0,0,0,255,255,127,0,0,1};
    const unsigned char remote[16] = {0x20,1,0x0d,0xb8,0,0,0,0,0,0,0,0,0,0,0,1};
    static const unsigned short ticket[] = L"2328-2329-00112233445566778899aabbccddeeff";
    static const unsigned short invalid[] = L"0000-2329-00112233445566778899aabbccddeeff";
    AG_TICKET parsed = {0};
    assert(AgParse(ticket, AG_TICKET_CHARS, &parsed));
    assert(parsed.port == 9000 && parsed.dsh == 9001);
    assert(!AgParse(L"2328-0000-00112233445566778899aabbccddeeff", AG_TICKET_CHARS, &parsed));
    assert(!AgParse(L"2328-2328-00112233445566778899aabbccddeeff", AG_TICKET_CHARS, &parsed));
    assert(!AgParse(L"2328-00112233445566778899aabbccddeeff", 37, &parsed));
#define RUN(command) AgCommand(command, sizeof(command)/sizeof(unsigned short)-1, &parsed)
#define CHECK L"--import=file:///C:/App%20Root/strict-windows-bound.mjs?auriga=2328-2329-00112233445566778899aabbccddeeff"
    assert(RUN(L"node.exe " CHECK L" --use-system-ca app.mjs"));
    assert(RUN(L"\"C:\\Program Files\\node.exe\" " CHECK));
    assert(!RUN(L"node.exe -e " CHECK));
    assert(!RUN(L"node.exe --import=file:///C:/strict-windows-bound.mjs?auriga=2328-2330-00112233445566778899aabbccddeeff"));
    assert(!RUN(L"node.exe " CHECK L"0"));
    assert(!RUN(L"node.exe --import=file:///C:/strict-windows-bound.mjs?auriga=2328-2329-00112233445566778899aabbccddeef0"));
    assert(!RUN(L"node.exe --import=file:///C:/strict-windows-bound.mjs?auriga=2328-"));
    assert(!RUN(L"node.exe --import=file:///C:/strict-windows-bound.mjs?auriga=2328-2329-00112233445566778899aabbccddeefg"));
    assert(!AgParse(ticket, AG_TICKET_CHARS - 1, &parsed));
    assert(!AgParse(invalid, AG_TICKET_CHARS, &parsed));
    assert(AgV6Local(loopback) == 2);
    assert(!AgAllow(9000, 9001, 6, AgV6Local(loopback), 9000, 0));
    assert(AgV6Local(mapped));
    assert(!AgV6Local(remote));
    assert(AgAllow(9000, 9001, 6, 1, 9000, 0));
    assert(AgAllow(9000, 9001, 6, 1, 9001, 0));
    assert(!AgAllow(9000, 0, 6, 1, 9001, 0));
    assert(!AgAllow(9000, 9001, 6, 1, 9002, 0));
    assert(!AgAllow(9000, 9001, 6, 0, 9001, 0));
    assert(!AgAllow(9000, 9001, 17, 1, 9001, 0));
    assert(!AgAllow(9000, 9001, 6, AgV6Local(loopback), 9001, 0));
    assert(AgAllow(9000, 9001, 6, AgV6Local(mapped), 9001, 0));
    assert(!AgAllow(9000, 9001, 6, 0, 9000, 0));
    assert(!AgAllow(9000, 9001, 17, 1, 9000, 0));
    assert(!AgAllow(9000, 9001, 17, 0, 53, 0));
    assert(!AgAllow(9000, 9001, 1, 1, 9000, 0));
    assert(AgAllow(9000, 9001, 6, 1, 9001, 1));
    assert(!AgAllow(9000, 9001, 6, 1, 55001, 1));
    assert(!AgAllow(9000, 9001, 6, 0, 55001, 1));
    assert(!AgAllow(0, 0, 6, 1, 9000, 0));
    assert(!AgAllow(0, 0, 6, 1, 9000, 1));
    return 0;
}
