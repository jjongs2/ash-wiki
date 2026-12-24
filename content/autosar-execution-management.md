---
title: AUTOSAR Execution Management
tags:
  - platform/autosar
verified: 2026-12-02
---

AUTOSAR R26-11 Adaptive Platform 설계 설명서는 **Execution Management**(EM)를 [[autosar-adaptive-platform|AUTOSAR Adaptive Platform]]의 초기화와 프로세스의 시작·종료를 비롯한 시스템 실행 관리 전반을 맡는 functional cluster로 정의한다. Execution Management는 운영체제와 함께 프로세스의 실행 중 스케줄링을 설정한다.[@autosar-ap-exp-platformdesign-2026]

## 시스템 시작

[[autosar-adaptive-platform#Machine과 프로세스|Machine]]이 시작되면 운영체제가 초기화된 뒤 Execution Management가 플랫폼의 첫 프로세스로 실행된다. Execution Management는 [[autosar-adaptive-platform#Functional cluster|Adaptive Platform Foundation]]의 functional cluster를 나타내는 플랫폼 수준 프로세스를 띄우고, Foundation이 돌기 시작하면 Adaptive Application의 프로세스를 이어 띄운다. 플랫폼 수준과 응용 수준 프로세스의 시작 순서는 Execution Management가 [[autosar-manifest|Machine Manifest와 Execution Manifest]]에 적은 의존성을 바탕으로 정한다.[@autosar-ap-exp-platformdesign-2026]

준비를 마친 Execution Management는 [[autosar-state-management#Machine State와 Function Group State|Machine State]]를 Off에서 Startup으로 바꾸고, 그동안 Startup Machine State에 속한 프로세스의 시작을 요청한다. Off는 Execution Management가 시작되기 전의 기본 상태다. 전이 조건이 채워지면 Execution Management는 [[autosar-state-management|State Management]]에 Startup 전이를 확인해 주고, 이때부터 Function Group 상태 변경을 시작하는 책임을 State Management에 넘긴다. 다만 운영체제의 init 프로세스나 마이크로커널의 사용자 수준 드라이버처럼 Adaptive Platform 밖에서 시작하고 관리하는 프로세스가 Execution Management보다 먼저 있을 수 있다.[@autosar-ap-sws-executionmanagement-2026]

![[diagrams/execution-management-startup.svg]]

## 책임

Execution Management의 책임은 셋으로 나뉜다.[@autosar-ap-exp-platformdesign-2026]

- **Platform Lifecycle Startup**: Adaptive Platform 시작 단계에 실행되어 Adaptive Platform과 배치된 응용을 초기화한다.
- **Application Lifecycle Management**: 배치된 응용을 순서대로 시작하고 종료한다. 배치된 응용이 무엇인지 파악하고, 선언된 실행 의존성에서 시작·종료 순서를 끌어낸다.
- **State Management Support**: 플랫폼 생명주기 시작을 마친 뒤, Function Group State를 바꿔 플랫폼과 응용의 생명주기 관리를 제어하는 서비스를 제공한다. 이로써 프로젝트마다 다른 정책은 State Management가 맡는다.[@autosar-ap-exp-platformdesign-2026]

응용의 실행 중 스케줄링은 운영체제가 맡고, Execution Management는 운영체제의 설정을 맡는다. 어느 응용을 언제 시작하고 끝낼지는 Execution Management가 아니라 State Management가 정해 Execution Management에 명령한다.[@autosar-ap-exp-platformdesign-2026]

## 프로세스

Modelled Process는 [[autosar-adaptive-platform#Machine과 프로세스|Executable]]의 인스턴스이고, Adaptive Platform에서 실행 중에 운영체제 프로세스로 실현된다. Execution Management는 응용의 경계와 상관없이 모든 Executable과 그로부터 나온 Modelled Process를 똑같이 다룬다. 이 릴리스는 대체로, 프로세스가 코드 안에서 운영체제 인터페이스 API를 불러 자기 스레드의 생성과 스케줄링을 스스로 제어한다고 가정한다. 그래서 Execution Management는 프로세스를 시작하고 끝내기만 하고, 프로세스가 도는 동안에는 State Management 메커니즘을 제공하는 것으로만 프로세스와 상호작용한다.[@autosar-ap-sws-executionmanagement-2026]

프로세스가 보는 자기 생명주기는 Execution State이고, Execution Management가 보는 프로세스의 생명주기는 Process State다. 프로세스가 Execution Management에 알릴 수 있는 Execution State는 시작된 뒤 알리는 `kRunning` 하나이고, 이를 알리지 않는 프로세스도 있다. Execution Management는 프로세스가 알려 오는 Execution State 변화로 Process State를 만들고 유지하며, Process State로 실행 의존성을 풀고 타임아웃 등을 관리한다. Process State에는 아래 다섯이 있고, 구현은 이와 충돌하거나 이를 대신하지 않는 Process State를 더 정의할 수 있다.[@autosar-ap-sws-executionmanagement-2026]

- **Idle**: 프로세스를 만들고 자원을 할당하기 전
- **Starting**: 프로세스를 만들고 자원을 할당한 뒤
- **Running**: 상태를 알리는 프로세스는 `kRunning` Execution State를 알린 뒤, 알리지 않는 프로세스는 Starting에서 곧바로 암묵적으로
- **Terminating**: Execution Management가 프로세스에 `SIGTERM` 시그널을 보낸 뒤
- **Terminated**: 프로세스가 끝나고 그 자원을 해제한 뒤[@autosar-ap-sws-executionmanagement-2026]

자원 할당만 보면 Terminated는 Idle과 같지만, Terminated는 프로세스가 이미 실행되고 끝나 필요하면 다시 시작할 수 있음을 Execution Management에 알린다.[@autosar-ap-sws-executionmanagement-2026]

![[diagrams/execution-management-process-states.svg]]

## Resource group

Execution Management는 응용의 프로세스를 하나 이상의 resource group에 배정하는 설정으로 [[freedom-from-interference|FFI]]를 지원한다. resource group마다 CPU 시간이나 메모리의 한도를 두어 응용이 쓸 수 있는 자원을 제한할 수 있다. 한 Machine에서 여러 Adaptive Application이 돌 수 있으므로, 잘못 동작하는 응용의 프로세스가 정해진 것보다 많은 CPU 시간을 써서 다른 응용의 동작에 영향을 주지 않게 하려는 것이다.[@autosar-ap-exp-platformdesign-2026]

Execution Management는 Machine을 올바르게 설정하는 일만 맡는다. 그에 따른 제한은 대개 운영체제가 강제하거나, [[autosar-persistency|Persistency]] 서비스 같은 다른 응용이 강제한다.[@autosar-ap-sws-executionmanagement-2026] Execution Management가 보기에는 Persistency를 비롯한 functional cluster도 모두 응용이다.[@autosar-ap-exp-platformdesign-2026]

## R26-11에서 빠진 Trusted Platform

AUTOSAR Adaptive Platform R25-11의 Execution Management 명세는 Trusted Platform을 두어, Machine에 Trust Anchor가 있으면 Execution Management가 프로세스를 시작하기 전에 그 Executable과 관련된 공유 객체, [[autosar-manifest#Processed Manifest|Processed Manifest]]의 무결성과 [[cybersecurity-property#Authenticity, 부인 방지, 인가|authenticity]]를 확인하게 했다.[@autosar-ap-sws-executionmanagement-2025] R26-11은 Execution Management 명세에서 Trusted Platform을 뺐다.[@autosar-ap-sws-executionmanagement-2026][@autosar-ap-tr-releaseoverview-2026]
