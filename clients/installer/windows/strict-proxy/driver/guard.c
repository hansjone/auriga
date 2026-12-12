// Windows x64 WDM companion. No packet modification or machine-wide deny rules.
// Only opt-in process instances and their subsequently created children are
// restricted. A failed opt-in cannot start DSH; see strict-windows-bound.mjs.
#pragma warning(push)
#pragma warning(disable: 4201 4324) // WDK anonymous unions and aligned structures.
#include <ntifs.h>
#include <wdmsec.h>
#include <initguid.h>
#include <fwpsk.h>
#include <fwpmk.h>
#pragma warning(pop)
#include "policy.h"

#define AG_TAG '2gUA'
#define AG_QUERY CTL_CODE(FILE_DEVICE_UNKNOWN, 0x800, METHOD_BUFFERED, FILE_READ_ACCESS)
#define AG_BUCKETS 127
#define AG_LEASE_MAX 256

DRIVER_INITIALIZE DriverEntry;
static DRIVER_DISPATCH AgDispatch;

typedef struct _LEASE {
    LIST_ENTRY link;
    PEPROCESS owner;
    AG_TICKET ticket;
    BOOLEAN used;
    PEPROCESS root;
    UINT64 listener;
} LEASE;

typedef struct _MEMBER {
    LIST_ENTRY link;
    HANDLE pid;
    PEPROCESS instance;
    LEASE *lease;
} MEMBER;

typedef struct _LAYER {
    const GUID *layer;
    GUID key;
    UINT32 registration;
} LAYER;

static const GUID DeviceClass =
    {0xf154918d,0x3017,0x469a,{0x80,0x39,0x08,0x3b,0xc2,0xf4,0xfa,0x16}};
static const GUID SubLayer =
    {0x9a2e477d,0x732f,0x4223,{0xb6,0x74,0x83,0x80,0x9b,0xa7,0xe2,0x44}};
#define AG_LAYER(key,n) {&FWPM_LAYER_ALE_##key, \
    {0xf0ab6d8a,0x4aea,0x44dd,{0x88,0x6b,0xf2,0x95,0x99,0xb0,0x24,n}},0}
static LAYER Layers[] = {
    AG_LAYER(AUTH_CONNECT_V4,1), AG_LAYER(AUTH_CONNECT_V6,2),
    AG_LAYER(AUTH_RECV_ACCEPT_V4,3), AG_LAYER(AUTH_RECV_ACCEPT_V6,4),
    AG_LAYER(AUTH_LISTEN_V4,5), AG_LAYER(AUTH_LISTEN_V6,6),
    AG_LAYER(ENDPOINT_CLOSURE_V4,7), AG_LAYER(ENDPOINT_CLOSURE_V6,8)
};
static HANDLE Engine;
static HANDLE Subscription;
static volatile LONG Active;
static KSPIN_LOCK Lock;
static LIST_ENTRY Leases;
static LIST_ENTRY Members[AG_BUCKETS];
static ULONG LeaseCount;

static LIST_ENTRY *Bucket(HANDLE pid)
{
    return &Members[((ULONG_PTR)pid >> 2) % AG_BUCKETS];
}

// The lock protects membership and the lifetime of every referenced LEASE.
// Process creation and exit are serialized by the kernel for each instance.
static MEMBER *FindMember(HANDLE pid)
{
    LIST_ENTRY *head = Bucket(pid), *e;
    for (e = head->Flink; e != head; e = e->Flink) {
        MEMBER *m = CONTAINING_RECORD(e, MEMBER, link);
        if (m->pid == pid) return m;
    }
    return NULL;
}

static LEASE *FindLease(PEPROCESS owner)
{
    LIST_ENTRY *e;
    for (e = Leases.Flink; e != &Leases; e = e->Flink) {
        LEASE *l = CONTAINING_RECORD(e, LEASE, link);
        if (l->owner == owner) return l;
    }
    return NULL;
}

static BOOLEAN Ready(void)
{
    return InterlockedCompareExchange(&Active,0,0) == 1 &&
        FwpmBfeStateGet0() == FWPM_SERVICE_RUNNING;
}

static NTSTATUS Arm(PFILE_OBJECT file, PEPROCESS owner, const AG_TICKET *ticket)
{
    KIRQL irql;
    NTSTATUS status = STATUS_ACCESS_DENIED;
    LEASE *l = ExAllocatePool2(POOL_FLAG_NON_PAGED, sizeof(*l), AG_TAG);
    if (!l) return STATUS_INSUFFICIENT_RESOURCES;
    ObReferenceObject(owner);
    l->owner = owner;
    l->ticket = *ticket;
    KeAcquireSpinLock(&Lock, &irql);
    if (LeaseCount < AG_LEASE_MAX && !FindLease(owner) &&
        !FindMember(PsGetProcessId(owner))) {
        InsertTailList(&Leases,&l->link);
        ++LeaseCount;
        file->FsContext = l;
        status = STATUS_SUCCESS;
    }
    KeReleaseSpinLock(&Lock, irql);
    if (!NT_SUCCESS(status)) {
        ObDereferenceObject(owner);
        ExFreePoolWithTag(l,AG_TAG);
    }
    return status;
}

static void Revoke(PFILE_OBJECT file)
{
    LEASE *l = file->FsContext;
    KIRQL irql;
    ULONG i;
    if (!l) return;
    file->FsContext = NULL;
    KeAcquireSpinLock(&Lock, &irql);
    RemoveEntryList(&l->link);
    --LeaseCount;
    for (i = 0; i < AG_BUCKETS; ++i) {
        LIST_ENTRY *head = &Members[i], *e;
        for (e = head->Flink; e != head; e = e->Flink) {
            MEMBER *m = CONTAINING_RECORD(e,MEMBER,link);
            if (m->lease == l) m->lease = NULL;
        }
    }
    KeReleaseSpinLock(&Lock,irql);
    ObDereferenceObject(l->owner);
    ExFreePoolWithTag(l,AG_TAG);
}

static BOOLEAN SameTicket(const AG_TICKET *a, const AG_TICKET *b)
{
    return a->port == b->port && a->dsh == b->dsh &&
        RtlCompareMemory(a->nonce,b->nonce,sizeof(a->nonce)) == sizeof(a->nonce);
}

static NTSTATUS Open(PFILE_OBJECT file, PEPROCESS caller)
{
    const UNICODE_STRING probe = RTL_CONSTANT_STRING(L"\\probe");
    const UNICODE_STRING arm = RTL_CONSTANT_STRING(L"\\arm-");
    const UNICODE_STRING bound = RTL_CONSTANT_STRING(L"\\bound-");
    UNICODE_STRING *name = &file->FileName;
    AG_TICKET ticket;
    KIRQL irql;
    BOOLEAN tagged;
    MEMBER *m;
    file->FsContext = NULL;
    if (!caller || file->RelatedFileObject || !Ready()) return STATUS_DEVICE_NOT_READY;
    if (RtlEqualUnicodeString(&probe,name,FALSE)) return STATUS_SUCCESS;
    if (RtlPrefixUnicodeString(&arm,name,FALSE) &&
        AgParse(name->Buffer + arm.Length / 2,(name->Length - arm.Length) / 2,&ticket))
        return Arm(file,caller,&ticket);
    if (!RtlPrefixUnicodeString(&bound,name,FALSE) ||
        !AgParse(name->Buffer + bound.Length / 2,(name->Length - bound.Length) / 2,&ticket))
        return STATUS_ACCESS_DENIED;
    KeAcquireSpinLock(&Lock,&irql);
    m = FindMember(PsGetProcessId(caller));
    tagged = m && m->instance == caller && m->lease && SameTicket(&m->lease->ticket,&ticket);
    KeReleaseSpinLock(&Lock,irql);
    return tagged ? STATUS_SUCCESS : STATUS_ACCESS_DENIED;
}

_Use_decl_annotations_
static NTSTATUS AgDispatch(PDEVICE_OBJECT device, PIRP irp)
{
    PIO_STACK_LOCATION s = IoGetCurrentIrpStackLocation(irp);
    NTSTATUS status = STATUS_INVALID_DEVICE_REQUEST;
    UNREFERENCED_PARAMETER(device);
    irp->IoStatus.Information = 0;
    switch (s->MajorFunction) {
    case IRP_MJ_CREATE:
        status = Open(s->FileObject,IoGetRequestorProcess(irp));
        if (NT_SUCCESS(status)) irp->IoStatus.Information = FILE_OPENED;
        break;
    case IRP_MJ_CLEANUP:
        Revoke(s->FileObject);
        status = STATUS_SUCCESS;
        break;
    case IRP_MJ_CLOSE:
        status = STATUS_SUCCESS;
        break;
    case IRP_MJ_DEVICE_CONTROL:
        if (s->Parameters.DeviceIoControl.IoControlCode == AG_QUERY &&
            s->Parameters.DeviceIoControl.OutputBufferLength >= sizeof(ULONG) &&
            irp->AssociatedIrp.SystemBuffer && Ready()) {
            *(ULONG *)irp->AssociatedIrp.SystemBuffer = 2;
            irp->IoStatus.Information = sizeof(ULONG);
            status = STATUS_SUCCESS;
        }
        break;
    }
    irp->IoStatus.Status = status;
    IoCompleteRequest(irp,IO_NO_INCREMENT);
    return status;
}

// Only inspect a creation command if its actual creator (not a spoofable
// inherited parent ID) has an outstanding ticket. Never inspect it under
// the spin lock: the counted string may reside in pageable memory.
static VOID NTAPI OnProcess(PEPROCESS instance,HANDLE pid,PPS_CREATE_NOTIFY_INFO info)
{
    KIRQL irql;
    AG_TICKET ticket = {0};
    MEMBER *item, *creator;
    LEASE *l;
    PEPROCESS owner;
    BOOLEAN root;
    if (!info) {
        KeAcquireSpinLock(&Lock,&irql);
        item = FindMember(pid);
        if (item && item->instance == instance) {
            if (item->lease && item->lease->root == instance) {
                item->lease->root = NULL;
                item->lease->listener = 0;
            }
            RemoveEntryList(&item->link);
        }
        else item = NULL;
        KeReleaseSpinLock(&Lock,irql);
        if (item) ExFreePoolWithTag(item,AG_TAG);
        return;
    }
    if (!NT_SUCCESS(info->CreationStatus)) return;
    owner = PsGetCurrentProcess();
    KeAcquireSpinLock(&Lock,&irql);
    // A later process-creation callback can veto a creation. Remove any
    // abandoned record before a recycled ID is used by a new instance.
    item = FindMember(pid);
    if (item && item->instance != instance) {
        RemoveEntryList(&item->link);
        ExFreePoolWithTag(item,AG_TAG);
    }
    creator = FindMember(info->CreatingThreadId.UniqueProcess);
    root = creator == NULL;
    if (root) {
        l = FindLease(owner);
        if (!l || l->used || PsGetProcessId(owner) != info->CreatingThreadId.UniqueProcess) {
            KeReleaseSpinLock(&Lock,irql);
            return;
        }
        ticket = l->ticket;
    }
    KeReleaseSpinLock(&Lock,irql);
    if (root && (!info->CommandLine || !AgCommand(info->CommandLine->Buffer,
        info->CommandLine->Length / sizeof(WCHAR),&ticket))) return;

    item = ExAllocatePool2(POOL_FLAG_NON_PAGED,sizeof(*item),AG_TAG);
    if (!item) {
        info->CreationStatus = STATUS_INSUFFICIENT_RESOURCES;
        return;
    }
    KeAcquireSpinLock(&Lock,&irql);
    if (root) {
        l = FindLease(owner);
        if (l && (l->used || !SameTicket(&ticket,&l->ticket))) l = NULL;
    } else {
        creator = FindMember(info->CreatingThreadId.UniqueProcess);
        l = creator ? creator->lease : NULL;
    }
    if (l && Active && !FindMember(pid)) {
        if (root) l->root = instance;
        l->used = TRUE;
        item->pid = pid;
        item->instance = instance;
        item->lease = l;
        InsertTailList(Bucket(pid),&item->link);
        item = NULL;
    }
    KeReleaseSpinLock(&Lock,irql);
    if (item) {
        ExFreePoolWithTag(item,AG_TAG);
        info->CreationStatus = STATUS_ACCESS_DENIED;
    }
}

// A port number alone is insufficient. A child may reach DSH_TEAM_BASE
// only while its own existing DSH root owns the matching listening endpoint.
// Matching the transport handle also accounts for a close before process exit.
static VOID ObserveListener(const FWPS_INCOMING_VALUES0 *in,
                            const FWPS_INCOMING_METADATA_VALUES0 *meta)
{
    KIRQL irql;
    UINT64 endpoint;
    UINT32 port, local;
    MEMBER *member;
    const FWP_VALUE0 *addr;
    if (!FWPS_IS_METADATA_FIELD_PRESENT(meta,FWPS_METADATA_FIELD_TRANSPORT_ENDPOINT_HANDLE))
        return;
    endpoint = meta->transportEndpointHandle;
    if (!endpoint) return;
    if (in->layerId == FWPS_LAYER_ALE_ENDPOINT_CLOSURE_V4 ||
        in->layerId == FWPS_LAYER_ALE_ENDPOINT_CLOSURE_V6) {
        LIST_ENTRY *e;
        KeAcquireSpinLock(&Lock,&irql);
        for (e = Leases.Flink; e != &Leases; e = e->Flink) {
            LEASE *l = CONTAINING_RECORD(e, LEASE, link);
            if (l->listener == endpoint) l->listener = 0;
        }
        KeReleaseSpinLock(&Lock,irql);
        return;
    }
    if (!FWPS_IS_METADATA_FIELD_PRESENT(meta,FWPS_METADATA_FIELD_PROCESS_ID)) return;
    if (in->layerId == FWPS_LAYER_ALE_AUTH_LISTEN_V4) {
        port = FWPS_FIELD_ALE_AUTH_LISTEN_V4_IP_LOCAL_PORT;
        local = FWPS_FIELD_ALE_AUTH_LISTEN_V4_IP_LOCAL_ADDRESS;
    } else {
        port = FWPS_FIELD_ALE_AUTH_LISTEN_V6_IP_LOCAL_PORT;
        local = FWPS_FIELD_ALE_AUTH_LISTEN_V6_IP_LOCAL_ADDRESS;
    }
    if (!in->incomingValue || port >= in->valueCount || local >= in->valueCount ||
        in->incomingValue[port].value.type != FWP_UINT16) return;
    addr = &in->incomingValue[local].value;
    if (addr->type == FWP_UINT32) {
        if (addr->uint32 != 0x7f000001) return;
    } else if (addr->type != FWP_BYTE_ARRAY16_TYPE || !addr->byteArray16 ||
               AgV6Local(addr->byteArray16->byteArray16) != 1) return;
    KeAcquireSpinLock(&Lock,&irql);
    member = FindMember((HANDLE)(ULONG_PTR)meta->processId);
    if (member && member->lease && member->instance == member->lease->root &&
        member->lease->ticket.dsh == in->incomingValue[port].value.uint16)
        member->lease->listener = endpoint;
    KeReleaseSpinLock(&Lock,irql);
}

#define AG_FIELDS(layer) \
    case FWPS_LAYER_ALE_AUTH_##layer: \
        proto = FWPS_FIELD_ALE_AUTH_##layer##_IP_PROTOCOL; \
        remote = FWPS_FIELD_ALE_AUTH_##layer##_IP_REMOTE_ADDRESS; \
        port = inbound ? FWPS_FIELD_ALE_AUTH_##layer##_IP_LOCAL_PORT : \
                         FWPS_FIELD_ALE_AUTH_##layer##_IP_REMOTE_PORT; break

static BOOLEAN Allowed(const FWPS_INCOMING_VALUES0 *in, USHORT proxy, USHORT dsh, BOOLEAN root)
{
    UINT32 proto, remote, port;
    const FWP_VALUE0 *addr;
    BOOLEAN local;
    BOOLEAN inbound = in->layerId == FWPS_LAYER_ALE_AUTH_RECV_ACCEPT_V4 ||
                      in->layerId == FWPS_LAYER_ALE_AUTH_RECV_ACCEPT_V6;
    switch (in->layerId) {
        AG_FIELDS(CONNECT_V4);
        AG_FIELDS(CONNECT_V6);
        AG_FIELDS(RECV_ACCEPT_V4);
        AG_FIELDS(RECV_ACCEPT_V6);
    default:
        return FALSE;
    }
    if (!in->incomingValue || proto >= in->valueCount || remote >= in->valueCount ||
        port >= in->valueCount || in->incomingValue[proto].value.type != FWP_UINT8 ||
        in->incomingValue[port].value.type != FWP_UINT16) return FALSE;
    addr = &in->incomingValue[remote].value;
    if (addr->type == FWP_UINT32) local = addr->uint32 == 0x7f000001;
    else if (addr->type == FWP_BYTE_ARRAY16_TYPE && addr->byteArray16)
        local = (BOOLEAN)AgV6Local(addr->byteArray16->byteArray16);
    else return FALSE;
    if (inbound && !root) return FALSE;
    return (BOOLEAN)AgAllow(proxy,dsh,in->incomingValue[proto].value.uint8,local,
                            in->incomingValue[port].value.uint16,inbound);
}

// Never convert an existing block into a permit. Our callouts only
// continue or veto. No filter depends on an image name, shared UID or path.
static VOID NTAPI Classify(const FWPS_INCOMING_VALUES0 *in,
    const FWPS_INCOMING_METADATA_VALUES0 *meta, VOID *data,
    const FWPS_FILTER0 *filter, UINT64 flowContext, FWPS_CLASSIFY_OUT0 *out)
{
    KIRQL irql;
    USHORT port = 0, dsh = 0;
    BOOLEAN scoped = FALSE, root = FALSE;
    MEMBER *member;
    UNREFERENCED_PARAMETER(data);
    UNREFERENCED_PARAMETER(filter);
    UNREFERENCED_PARAMETER(flowContext);
    if (in->layerId == FWPS_LAYER_ALE_AUTH_LISTEN_V4 ||
        in->layerId == FWPS_LAYER_ALE_AUTH_LISTEN_V6 ||
        in->layerId == FWPS_LAYER_ALE_ENDPOINT_CLOSURE_V4 ||
        in->layerId == FWPS_LAYER_ALE_ENDPOINT_CLOSURE_V6) {
        ObserveListener(in,meta);
        if ((out->rights & FWPS_RIGHT_ACTION_WRITE) && out->actionType != FWP_ACTION_BLOCK)
            out->actionType = FWP_ACTION_CONTINUE;
        return;
    }
    if (out->actionType == FWP_ACTION_BLOCK) return;
    if (FWPS_IS_METADATA_FIELD_PRESENT(meta,FWPS_METADATA_FIELD_PROCESS_ID)) {
        KeAcquireSpinLock(&Lock,&irql);
        member = FindMember((HANDLE)(ULONG_PTR)meta->processId);
        if (member) {
            scoped = TRUE;
            if (member->lease && Active) {
                port = member->lease->ticket.port;
                if (member->lease->listener) dsh = member->lease->ticket.dsh;
                root = member->lease->root == member->instance;
            }
        }
        KeReleaseSpinLock(&Lock,irql);
    }
    if (scoped && !Allowed(in,port,dsh,root)) {
        if ((out->rights & FWPS_RIGHT_ACTION_WRITE) || out->actionType == FWP_ACTION_PERMIT) {
            out->actionType = FWP_ACTION_BLOCK;
            out->rights &= ~FWPS_RIGHT_ACTION_WRITE;
        }
    } else if (out->rights & FWPS_RIGHT_ACTION_WRITE) {
        out->actionType = FWP_ACTION_CONTINUE;
    }
}

static NTSTATUS NTAPI Notify(FWPS_CALLOUT_NOTIFY_TYPE event,
    const GUID *filterKey, FWPS_FILTER0 *filter)
{
    UNREFERENCED_PARAMETER(filterKey);
    UNREFERENCED_PARAMETER(filter);
    if (event == FWPS_CALLOUT_NOTIFY_DELETE_FILTER) InterlockedExchange(&Active,0);
    return STATUS_SUCCESS;
}

static VOID CALLBACK BfeChanged(VOID *context,FWPM_SERVICE_STATE state)
{
    UNREFERENCED_PARAMETER(context);
    if (state != FWPM_SERVICE_RUNNING) InterlockedExchange(&Active,0);
}

static NTSTATUS InstallLayer(PDEVICE_OBJECT device,LAYER *layer)
{
    FWPS_CALLOUT0 hooks = {0};
    FWPM_CALLOUT0 callout = {0};
    FWPM_FILTER0 rule = {0};
    NTSTATUS status;
    hooks.calloutKey = layer->key;
    hooks.classifyFn = Classify;
    hooks.notifyFn = Notify;
    status = FwpsCalloutRegister0(device,&hooks,&layer->registration);
    if (!NT_SUCCESS(status)) return status;
    callout.calloutKey = layer->key;
    callout.displayData.name = L"Auriga Desktop connection guard";
    callout.applicableLayer = *layer->layer;
    status = FwpmCalloutAdd0(Engine,&callout,NULL,NULL);
    if (!NT_SUCCESS(status)) return status;
    rule.displayData.name = callout.displayData.name;
    rule.layerKey = *layer->layer;
    rule.subLayerKey = SubLayer;
    rule.action.type = (layer->layer == &FWPM_LAYER_ALE_AUTH_LISTEN_V4 ||
                        layer->layer == &FWPM_LAYER_ALE_AUTH_LISTEN_V6 ||
                        layer->layer == &FWPM_LAYER_ALE_ENDPOINT_CLOSURE_V4 ||
                        layer->layer == &FWPM_LAYER_ALE_ENDPOINT_CLOSURE_V6) ?
                        FWP_ACTION_CALLOUT_INSPECTION : FWP_ACTION_CALLOUT_UNKNOWN;
    rule.action.calloutKey = layer->key;
    rule.weight.type = FWP_EMPTY;
    return FwpmFilterAdd0(Engine,&rule,NULL,NULL);
}

static NTSTATUS StartFiltering(PDEVICE_OBJECT device)
{
    NTSTATUS status;
    ULONG i;
    FWPM_SESSION0 session = {0};
    FWPM_SUBLAYER0 sub = {0};
    session.flags = FWPM_SESSION_FLAG_DYNAMIC;
    session.displayData.name = L"Auriga Desktop";
    status = FwpmEngineOpen0(NULL,RPC_C_AUTHN_WINNT,NULL,&session,&Engine);
    if (!NT_SUCCESS(status)) return status;
    status = FwpmTransactionBegin0(Engine,0);
    if (!NT_SUCCESS(status)) return status;
    sub.subLayerKey = SubLayer;
    sub.displayData.name = session.displayData.name;
    sub.weight = 0xf000;
    status = FwpmSubLayerAdd0(Engine,&sub,NULL);
    for (i = 0; i < RTL_NUMBER_OF(Layers) && NT_SUCCESS(status); ++i)
        status = InstallLayer(device,&Layers[i]);
    if (NT_SUCCESS(status)) status = FwpmTransactionCommit0(Engine);
    if (!NT_SUCCESS(status)) FwpmTransactionAbort0(Engine);
    return status;
}

_Use_decl_annotations_
NTSTATUS DriverEntry(PDRIVER_OBJECT driver,PUNICODE_STRING registry)
{
    UNICODE_STRING name = RTL_CONSTANT_STRING(L"\\Device\\AurigaStrictProxyV2");
    PDEVICE_OBJECT device = NULL;
    NTSTATUS status;
    ULONG i;
    UNREFERENCED_PARAMETER(registry);
    if (FwpmBfeStateGet0() != FWPM_SERVICE_RUNNING) return STATUS_DEVICE_NOT_READY;
    KeInitializeSpinLock(&Lock);
    InitializeListHead(&Leases);
    for (i = 0; i < AG_BUCKETS; ++i) InitializeListHead(&Members[i]);
    driver->MajorFunction[IRP_MJ_CREATE] = AgDispatch;
    driver->MajorFunction[IRP_MJ_CLEANUP] = AgDispatch;
    driver->MajorFunction[IRP_MJ_CLOSE] = AgDispatch;
    driver->MajorFunction[IRP_MJ_DEVICE_CONTROL] = AgDispatch;
    status = IoCreateDeviceSecure(driver,0,&name,FILE_DEVICE_UNKNOWN,FILE_DEVICE_SECURE_OPEN,
        FALSE,&SDDL_DEVOBJ_SYS_ALL_ADM_RWX_WORLD_R,&DeviceClass,&device);
    if (!NT_SUCCESS(status)) return status;
    // No hot-unload while scoped processes exist. The administrator removes
    // the optional companion at reboot. The WFP session has no persistent rules.
    status = FwpmBfeStateSubscribeChanges0(device,BfeChanged,NULL,&Subscription);
    if (NT_SUCCESS(status)) status = StartFiltering(device);
    if (NT_SUCCESS(status)) status = PsSetCreateProcessNotifyRoutineEx(OnProcess,FALSE);
    if (NT_SUCCESS(status)) {
        InterlockedExchange(&Active,1);
        device->Flags &= ~DO_DEVICE_INITIALIZING;
        return STATUS_SUCCESS;
    }

    if (Subscription) FwpmBfeStateUnsubscribeChanges0(Subscription);
    if (Engine) FwpmEngineClose0(Engine);
    for (i = 0; i < RTL_NUMBER_OF(Layers); ++i)
        if (Layers[i].registration) FwpsCalloutUnregisterById0(Layers[i].registration);
    IoDeleteDevice(device);
    return status;
}
