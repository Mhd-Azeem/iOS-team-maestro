import {test,expect, type Page} from '@playwright/test';
test.use({serviceWorkers:"block"});

async function setup(page:Page,role='TEACHER'){
  await page.setViewportSize({width:360,height:780});
  await page.addInitScript(()=>localStorage.setItem("sat_token","fixture"));
  const routes:Record<string,unknown>={
    "public/status":{initialized:true},
    me:{user:{id:5,role,full_name:"M. I. Ahamed",username:"teacher"},school:{id:3,name:"Mawathupola M.M.V.",short_name:"MMV"}},
    dashboard:{totalStudents:78,presentToday:22,absentToday:2,submitted:1,totalClasses:2,pending:[{id:2}]},
    classes:[{id:1,display_name:"Grade 6 A"},{id:2,display_name:"Grade 6 B"}],
    "attendance/history":[{id:1,class_name:"Grade 6 A",date:"2026-11-02",submitted_by:"Ahmed",present_count:22,absent_count:2}],
    grades:[],attendance:{ok:true}
  };
  await page.route("**/api/**",async route=>{
    const url=new URL(route.request().url()),key=url.pathname.slice(5);
    const id=Number(url.searchParams.get('class_id'));
    const json=key==="students"?[1,2].map(n=>({id:id*10+n,class_id:id,admission_number:'A00'+n,full_name:'Student '+id+n})):routes[key]??[];
    await route.fulfill({json,headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Authorization, Content-Type"}});
  });
  await page.goto("/");
  await expect(page.locator(".dial")).toHaveText("50%");
  await expect(page.locator("main")).toHaveJSProperty("scrollLeft",0);
  expect(await page.locator("main").evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
}

test("Class shortcuts, draft isolation, search and complete submission",async({page})=>{
  await setup(page);
  await page.getByRole("button",{name:"Pending 1"}).click();
  await expect(page.locator(".openClass")).toHaveCount(1);
  await page.locator(".openClass").click();
  await page.locator(".presentChoice span").first().click();
  await expect(page.locator(".primaryAction")).toBeDisabled();
  await page.locator("select").selectOption("1");
  await expect(page.getByText("Student 11")).toBeVisible();
  await expect(page.locator("input:checked")).toHaveCount(0);
  await page.locator("select").selectOption("2");
  await expect(page.locator("input:checked")).toHaveCount(1);
  await page.getByRole("searchbox").fill("A002");
  await expect(page.locator(".student")).toHaveCount(1);
  await page.locator(".absentChoice span").click();
  const request=page.waitForRequest(r=>r.method()==="POST"&&r.url().endsWith("/api/attendance"));
  await page.locator(".primaryAction").click();
  expect((await request).postDataJSON().records).toEqual([{student_id:21,status:"PRESENT"},{student_id:22,status:"ABSENT"}]);
  await expect(page.locator(".modal")).toBeVisible();
  await expect(page.locator("input:checked")).toHaveCount(0);
});

test("Admin navigation, history filters and invalid bulk entries",async({page})=>{
  await setup(page,"SCHOOL_ADMIN");
  await expect(page.locator(".openClass")).toHaveCount(0);
  await page.locator(".bottom").getByText("History").click();
  await page.getByRole("searchbox").fill("Ahmed");
  await expect(page.locator(".historyRow")).toHaveCount(1);
  await page.getByRole("searchbox").fill("No match");
  await expect(page.locator(".historyRow")).toHaveCount(0);
  await page.locator(".bottom").getByText("Students").click();
  await page.getByText("Bulk Add",{exact:true}).click();
  await page.locator("textarea").fill("123");
  await page.locator(".primaryAction").click();
  await expect(page.locator(".error")).toContainText("Line 1");
});
