# QEMU for build/vm/vm.sh's container mode (KODARE_VM_QEMU=podman): a host without QEMU, and without sudo to install
# it, but with podman and a /dev/kvm the user may open, runs the VMs from this image (rootless podman, --device
# /dev/kvm, --network host). vm.sh builds it as localhost/kodare-qemu when it is missing. Both architectures: the
# host's QEMU system emulator comes with qemu-kvm-core; the virtio GPU modules are the VMs' screens.
FROM registry.fedoraproject.org/fedora:45
RUN dnf install -y --setopt=install_weak_deps=False --skip-unavailable qemu-kvm-core qemu-img edk2-aarch64 \
      qemu-device-display-virtio-gpu qemu-device-display-virtio-gpu-pci qemu-device-display-virtio-vga \
    && dnf clean all
