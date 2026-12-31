# Programs for the boards

- `blinky/`, `bluetooth_led/`: for the nRF54L15 DK, based on Nordic's nRF Connect SDK v3.4.3 samples (Nordic's license applies).
- `nrf93m1_button/`: for the nRF93M1 DK. `button.patch` holds our changes to Nordic's
  [ncs-serial-modem-host-applications](https://github.com/nrfconnect/ncs-serial-modem-host-applications) at v1.6.0:

      git clone --branch v1.6.0 https://github.com/nrfconnect/ncs-serial-modem-host-applications
      cd ncs-serial-modem-host-applications && git apply ../button.patch

  Build `applications/93m1_at` for `nrf93m1dk/nrf54l15/cpuapp/ns` with nRF Connect SDK v3.5.0-preview6.
  Secrets go in a private `.conf` file next to `prj.conf`, never in git.
